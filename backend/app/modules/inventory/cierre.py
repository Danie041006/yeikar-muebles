"""Cierre de inventario de productos de reventa (incluye plásticos).

Reconstruye el stock AL CORTE del mes desde el kardex de productos
(`movimiento_producto_inventario`), sin tocar existencias ni movimientos.
El valor se expresa en la moneda nativa de cada producto (nunca se mezclan
USD y COP) y se calcula a costo y a precio de venta.

Reglas del kardex (las mismas de `inventory.service.registrar_movimiento_producto`):
  - ENTRADA y DEVOLUCION suman.
  - SALIDA y DAÑO restan.
  - AJUSTE fija el stock al valor contado (no es un delta).
El corte incluye TODO el último día del mes (hora Venezuela).
"""

from __future__ import annotations

from calendar import monthrange
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional

from sqlalchemy.orm import Session

from app.core.hora_ve import hoy_ve
from app.modules.catalogos.model import CategoriaInventario, Moneda
from app.modules.inventory import schemas
from app.modules.inventory.model import MovimientoProductoInventario, ProductoInventario
from app.modules.productos.model import Producto

CENTAVO = Decimal("0.01")
SIN_CATEGORIA = "SIN CATEGORÍA"


def _dec(valor) -> Decimal:
    return Decimal(str(valor or 0))


def _dinero(valor: Decimal) -> Decimal:
    return valor.quantize(CENTAVO, rounding=ROUND_HALF_UP)


def _cantidad(valor: Decimal) -> Decimal:
    return valor.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _periodo(mes: str) -> tuple[date, date, date, bool]:
    """Devuelve (desde, hasta, ultimo, en_curso) con corte en hora VE."""
    desde = date.fromisoformat(f"{mes}-01")
    if desde in (date(1, 1, 1), date(9999, 12, 1)):
        raise ValueError("El mes no permite establecer el cierre.")
    ultimo = desde.replace(day=monthrange(desde.year, desde.month)[1])
    hoy = hoy_ve()
    en_curso = desde <= hoy <= ultimo
    hasta = hoy if en_curso else ultimo
    return desde, hasta, ultimo, en_curso


def obtener_cierre_inventario(db: Session, mes: str) -> schemas.CierreInventarioResponse:
    """Cierre de inventario del mes calendario indicado (YYYY-MM)."""
    desde, hasta, _ultimo, en_curso = _periodo(mes)
    return construir_cierre_inventario(db, mes=mes, desde=desde, hasta=hasta, en_curso=en_curso)


def construir_cierre_inventario(
    db: Session,
    *,
    mes: str,
    desde: date,
    hasta: date,
    en_curso: bool,
) -> schemas.CierreInventarioResponse:
    """Arma el cierre usando el corte ya resuelto por el informe mensual."""
    corte_fin = datetime.combine(hasta + timedelta(days=1), time.min)

    # Categorías: se resuelven en memoria (son pocas) para armar la jerarquía.
    categorias = {c.id: c for c in db.query(CategoriaInventario).all()}

    def _raiz(categoria: Optional[CategoriaInventario]) -> Optional[CategoriaInventario]:
        actual = categoria
        vistos = 0
        while actual is not None and actual.parent_id and vistos < 10:
            actual = categorias.get(actual.parent_id)
            vistos += 1
        return actual

    monedas = {m.id: m.codigo for m in db.query(Moneda).all()}

    productos = (
        db.query(Producto)
        .filter(Producto.es_reventa.is_(True))
        .all()
    )
    if not productos:
        return schemas.CierreInventarioResponse(
            mes=mes, desde=desde, hasta=hasta, en_curso=en_curso, por_moneda=[],
            kardex_desde=None,
        )
    ids = [p.id for p in productos]

    # ── Replay del kardex hasta el corte, por producto+ubicación ──────────
    # Se leen también los movimientos posteriores al corte para poder
    # reconciliar contra el stock actual (avisos de diferencia de kardex).
    hoy = hoy_ve()
    corte_hoy = datetime.combine(hoy + timedelta(days=1), time.min)
    stock: dict[tuple[int, int], Decimal] = defaultdict(lambda: Decimal("0"))
    stock_hoy: dict[tuple[int, int], Decimal] = defaultdict(lambda: Decimal("0"))
    movimientos = (
        db.query(MovimientoProductoInventario)
        .filter(
            MovimientoProductoInventario.producto_id.in_(ids),
            MovimientoProductoInventario.fecha < corte_hoy,
        )
        .order_by(
            MovimientoProductoInventario.producto_id,
            MovimientoProductoInventario.ubicacion_id,
            MovimientoProductoInventario.fecha,
            MovimientoProductoInventario.id,
        )
        .all()
    )

    def _aplicar(clave, mov) -> None:
        cantidad = _dec(mov.cantidad)
        if mov.tipo == "AJUSTE":
            stock[clave] = cantidad
        elif mov.tipo in ("ENTRADA", "DEVOLUCION"):
            stock[clave] += cantidad
        elif mov.tipo in ("SALIDA", "DAÑO", "DANO"):
            stock[clave] -= cantidad
        # Tipos desconocidos: se ignoran (no se inventa un signo).

    for mov in movimientos:
        clave = (mov.producto_id, mov.ubicacion_id)
        if mov.fecha < corte_fin:
            _aplicar(clave, mov)
        # Replay hasta hoy: misma lógica, sin importar el corte del informe.
        cantidad = _dec(mov.cantidad)
        if mov.tipo == "AJUSTE":
            stock_hoy[clave] = cantidad
        elif mov.tipo in ("ENTRADA", "DEVOLUCION"):
            stock_hoy[clave] += cantidad
        elif mov.tipo in ("SALIDA", "DAÑO", "DANO"):
            stock_hoy[clave] -= cantidad

    stock_producto: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for (producto_id, _ubicacion_id), cantidad in stock.items():
        stock_producto[producto_id] += cantidad

    # Stock actual real (la fuente operativa): se usa para el mes en curso,
    # donde el corte es HOY. Así el cierre nunca contradice el inventario.
    stock_real: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for fila in (
        db.query(ProductoInventario)
        .filter(ProductoInventario.producto_id.in_(ids))
        .all()
    ):
        stock_real[fila.producto_id] += _dec(fila.cantidad)

    if en_curso:
        stock_producto = stock_real

    # Reconciliación: replay hasta hoy vs stock real. Una diferencia significa
    # que hubo un cambio de stock sin movimiento (corrección manual/legacy);
    # se avisa en el cierre para que se revise, sin inventar el ajuste.
    replay_hoy: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for (producto_id, _ubicacion_id), cantidad in stock_hoy.items():
        replay_hoy[producto_id] += cantidad
    diferencias = sorted(
        producto.nombre
        for producto in productos
        if abs(replay_hoy.get(producto.id, Decimal("0")) - stock_real.get(producto.id, Decimal("0"))) > Decimal("0.001")
    )
    kardex_desde = min((mov.fecha.date() for mov in movimientos), default=None)

    # ── Último costo de compra al corte (por producto) ───────────────────
    costos_compra: dict[int, Decimal] = {}
    entradas = (
        db.query(MovimientoProductoInventario)
        .filter(
            MovimientoProductoInventario.producto_id.in_(ids),
            MovimientoProductoInventario.fecha < corte_fin,
            MovimientoProductoInventario.tipo == "ENTRADA",
            MovimientoProductoInventario.costo_unitario.isnot(None),
            MovimientoProductoInventario.costo_unitario > 0,
        )
        .order_by(
            MovimientoProductoInventario.producto_id,
            MovimientoProductoInventario.fecha,
            MovimientoProductoInventario.id,
        )
        .all()
    )
    for mov in entradas:
        costos_compra[mov.producto_id] = _dec(mov.costo_unitario)

    # ── Agrupación por moneda y jerarquía de categorías ──────────────────
    # {moneda: {root_id: {"nombre", "orden", "subs": {sub_id: {...}}}}}
    grupos: dict[str, dict] = defaultdict(dict)

    for producto in productos:
        cantidad = stock_producto.get(producto.id)
        if cantidad is None or _cantidad(cantidad) <= 0:
            continue

        categoria = categorias.get(producto.categoria_inventario_id)
        raiz = _raiz(categoria) if categoria else None
        subcategoria = categoria if raiz is not None and categoria is not raiz else None

        if raiz is None:
            root_key = None
            root_nombre = SIN_CATEGORIA
            root_orden = 999_999
        else:
            root_key = raiz.id
            root_nombre = raiz.nombre
            root_orden = raiz.orden or 0

        if subcategoria is None:
            sub_key = None
            sub_nombre = None
            sub_orden = 0
        else:
            sub_key = subcategoria.id
            sub_nombre = subcategoria.nombre
            sub_orden = subcategoria.orden or 0

        codigo_moneda = monedas.get(producto.moneda_id or 1, "COP")
        grupo_moneda = grupos[codigo_moneda]
        grupo = grupo_moneda.setdefault(root_key, {
            "nombre": root_nombre, "orden": root_orden, "subs": {},
        })
        sub = grupo["subs"].setdefault(sub_key, {
            "nombre": sub_nombre, "orden": sub_orden, "items": [],
        })

        costo_unitario = costos_compra.get(producto.id)
        costo_origen = "COMPRA" if costo_unitario is not None else None
        if costo_unitario is None:
            costo_catalogo = _dec(producto.precio_costo_base)
            if costo_catalogo > 0:
                costo_unitario = costo_catalogo
                costo_origen = "CATALOGO"

        precio_venta = producto.precio_venta_base
        precio_venta = _dec(precio_venta) if precio_venta is not None else None
        if precio_venta is not None and precio_venta <= 0:
            precio_venta = None

        cantidad = _cantidad(cantidad)
        valor_costo = (
            _dinero(cantidad * costo_unitario) if costo_unitario is not None else None
        )
        valor_venta = _dinero(cantidad * precio_venta) if precio_venta is not None else None

        sub["items"].append(schemas.CierreInventarioItem(
            producto_id=producto.id,
            nombre=producto.nombre,
            codigo=producto.codigo,
            categoria=root_nombre,
            subcategoria=sub_nombre,
            cantidad=cantidad,
            costo_unitario=_dinero(costo_unitario) if costo_unitario is not None else None,
            valor_costo=valor_costo,
            precio_venta=_dinero(precio_venta) if precio_venta is not None else None,
            valor_venta=valor_venta,
            sin_costo=costo_unitario is None,
            costo_origen=costo_origen,
        ))

    por_moneda: list[schemas.CierreInventarioMoneda] = []
    for codigo in sorted(grupos, key=lambda c: (c != "COP", c)):
        raices = sorted(grupos[codigo].values(), key=lambda g: (g["orden"], g["nombre"]))
        grupos_resp: list[schemas.CierreInventarioGrupo] = []
        total_moneda = Decimal("0")
        total_venta_moneda = Decimal("0")
        unidades_moneda = Decimal("0")
        sin_costo_moneda = 0

        for grupo in raices:
            subs = sorted(grupo["subs"].values(), key=lambda s: (s["orden"], s["nombre"] or ""))
            subs_resp: list[schemas.CierreInventarioSubgrupo] = []
            total_grupo = Decimal("0")
            total_venta_grupo = Decimal("0")
            unidades_grupo = Decimal("0")
            sin_costo_grupo = 0

            for sub in subs:
                items = sorted(sub["items"], key=lambda i: i.nombre.upper())
                total_sub = sum((i.valor_costo for i in items if i.valor_costo is not None), Decimal("0"))
                total_venta_sub = sum((i.valor_venta for i in items if i.valor_venta is not None), Decimal("0"))
                unidades_sub = sum((i.cantidad for i in items), Decimal("0"))
                sin_costo_sub = sum(1 for i in items if i.sin_costo)

                subs_resp.append(schemas.CierreInventarioSubgrupo(
                    nombre=sub["nombre"] or grupo["nombre"],
                    items=items,
                    unidades=_cantidad(unidades_sub),
                    total_costo=_dinero(total_sub),
                    total_venta=_dinero(total_venta_sub),
                    productos_sin_costo=sin_costo_sub,
                ))
                total_grupo += total_sub
                total_venta_grupo += total_venta_sub
                unidades_grupo += unidades_sub
                sin_costo_grupo += sin_costo_sub

            grupos_resp.append(schemas.CierreInventarioGrupo(
                nombre=grupo["nombre"],
                subgrupos=subs_resp,
                unidades=_cantidad(unidades_grupo),
                total_costo=_dinero(total_grupo),
                total_venta=_dinero(total_venta_grupo),
                productos_sin_costo=sin_costo_grupo,
            ))
            total_moneda += total_grupo
            total_venta_moneda += total_venta_grupo
            unidades_moneda += unidades_grupo
            sin_costo_moneda += sin_costo_grupo

        por_moneda.append(schemas.CierreInventarioMoneda(
            moneda=codigo,
            unidades=_cantidad(unidades_moneda),
            total_costo=_dinero(total_moneda),
            total_venta=_dinero(total_venta_moneda),
            productos_sin_costo=sin_costo_moneda,
            grupos=grupos_resp,
        ))

    return schemas.CierreInventarioResponse(
        mes=mes, desde=desde, hasta=hasta, en_curso=en_curso,
        diferencias_kardex=len(diferencias),
        productos_con_diferencia=diferencias[:50],
        kardex_desde=kardex_desde,
        por_moneda=por_moneda,
    )
