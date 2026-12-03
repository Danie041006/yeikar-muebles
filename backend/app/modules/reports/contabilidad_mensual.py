"""Lecturas de caja, gastos y compras para el corte mensual."""

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session, joinedload, selectinload

from app.modules.cuentas_por_pagar.model import CuentaPorPagar, PagoCuentaPorPagar
from app.modules.gastos.model import Gasto
from app.modules.gastos.service import CLASIFICACIONES_GASTO
from app.modules.inventory.model import (
    CompraInventarioMultiple,
    EntradaCompraPago,
    MovimientoInventario,
    MovimientoProductoInventario,
)
from app.modules.purchases.model import Compra
from app.modules.reports import schemas
from app.modules.reports.model import MetodoCaja, MovimientoCaja

ZERO = Decimal("0")


def saldos_de_caja(
    db: Session, desde: date, fin: date, monedas: dict[int, str],
) -> list[schemas.LineaSaldoCajaInforme]:
    """Mismo libro y signo que Cuentas, agrupado por cuenta y moneda real."""
    movimiento = MovimientoCaja
    en_mes = movimiento.fecha >= desde
    salida = movimiento.tipo == "SALIDA"
    entrada = movimiento.tipo.in_(("ENTRADA", "APERTURA"))
    traspaso = movimiento.transferencia_id.is_not(None)
    firmado = case((salida, -movimiento.monto), else_=movimiento.monto)

    def total(condicion, monto=movimiento.monto):
        return func.sum(case((condicion, monto), else_=0))

    filas = (
        db.query(
            movimiento.metodo_caja_id,
            movimiento.moneda_id,
            total(movimiento.fecha < desde, firmado).label("inicial"),
            total(en_mes & entrada).label("entradas"),
            total(en_mes & salida).label("salidas"),
            total(en_mes & (movimiento.tipo == "AJUSTE")).label("ajustes"),
            total(en_mes & entrada & traspaso).label("traspasos_entrada"),
            total(en_mes & salida & traspaso).label("traspasos_salida"),
        )
        .filter(movimiento.fecha < fin)
        .group_by(movimiento.metodo_caja_id, movimiento.moneda_id)
        .all()
    )
    por_cuenta = defaultdict(dict)
    for fila in filas:
        por_cuenta[fila.metodo_caja_id][fila.moneda_id] = fila

    salida_cuentas = []
    cuentas = db.query(MetodoCaja).order_by(MetodoCaja.orden, MetodoCaja.id).all()
    for cuenta in cuentas:
        saldos = por_cuenta[cuenta.id]
        moneda_cuenta = cuenta.moneda_id or 1
        if cuenta.activo and moneda_cuenta not in saldos:
            salida_cuentas.append(schemas.LineaSaldoCajaInforme(
                metodo_caja_id=cuenta.id, nombre=cuenta.nombre, moneda=monedas[moneda_cuenta],
            ))
        for moneda_id, saldo in sorted(saldos.items()):
            salida_cuentas.append(schemas.LineaSaldoCajaInforme(
                metodo_caja_id=cuenta.id,
                nombre=cuenta.nombre,
                moneda=monedas[moneda_id],
                saldo_inicial=saldo.inicial,
                entradas=saldo.entradas,
                salidas=saldo.salidas,
                ajustes=saldo.ajustes,
                traspasos_entrada=saldo.traspasos_entrada,
                traspasos_salida=saldo.traspasos_salida,
                saldo=saldo.inicial + saldo.entradas - saldo.salidas + saldo.ajustes,
            ))
    return salida_cuentas


def cuentas_por_pagar_al_corte(
    db: Session, fin: date, monedas: dict[int, str],
) -> list[schemas.CuentaPorPagarMensual]:
    deudas = (
        db.query(CuentaPorPagar)
        .options(
            joinedload(CuentaPorPagar.proveedor),
            selectinload(CuentaPorPagar.pagos.and_(PagoCuentaPorPagar.fecha < fin)),
        )
        .filter(CuentaPorPagar.fecha < fin)
        .order_by(CuentaPorPagar.fecha, CuentaPorPagar.id)
        .populate_existing()
        .all()
    )
    pendientes = []
    for deuda in deudas:
        abonado = sum((pago.monto for pago in deuda.pagos if pago.fecha < fin), ZERO)
        if deuda.monto > abonado:
            pendientes.append(schemas.CuentaPorPagarMensual(
                id=deuda.id, proveedor=deuda.proveedor.nombre, descripcion=deuda.descripcion,
                fecha=deuda.fecha, moneda=monedas[deuda.moneda_id], total=deuda.monto,
                pagado=abonado, saldo=deuda.monto - abonado,
            ))
    return pendientes


_OTROS_GASTOS = {
    "GASTO_FAMILIAR", "GASTO_PERSONAL", "GASTO_CASA", "NOMINA_CASA", "SERVICIO_CASA",
    "PRESTAMO", "DONACION", "GASTO_INVERSION", "GASTO_CONSTRUCCION",
}
_TIPOS_INVENTARIO = {
    "COMPRA DE INSUMOS", "COMPRA INVENTARIO REVENTA",
    "FLETE / LLEVADA DE INSUMO", "FLETE / LLEVADA REVENTA",
}
_TIPOS_COSTO_PRODUCCION = {"CONSUMO DE MATERIA PRIMA EN PRODUCCIÓN", "MANO DE OBRA DE PRODUCCIÓN"}
_CATEGORIAS_RESULTADO = {"ADMINISTRATIVO", "FINANCIERO", "IMPUESTO"}


def grupos_de_gastos(
    db: Session, desde: date, fin: date, monedas: dict[int, str],
) -> tuple[list[schemas.GrupoGastosMensual], dict[str, schemas.GastosEstadoResultados]]:
    gastos = (
        db.query(Gasto).options(joinedload(Gasto.tipo_gasto))
        .filter(Gasto.fecha >= desde, Gasto.fecha < fin)
        .order_by(Gasto.monto.desc(), Gasto.id)
        .all()
    )
    ids = [gasto.id for gasto in gastos]
    compras_ids = {
        fila[0]
        for columna in (MovimientoInventario.gasto_id, MovimientoInventario.llevada_gasto_id, EntradaCompraPago.gasto_id)
        for fila in db.query(columna).filter(columna.in_(ids)).all()
    } if ids else set()
    if ids:
        compras_ids.update(fila[0] for fila in db.query(CuentaPorPagar.gasto_id).filter(
            CuentaPorPagar.gasto_id.in_(ids),
            CuentaPorPagar.origen_tipo.in_(("ENTRADA_INVENTARIO", "COMPRA_INVENTARIO_MULTIPLE")),
        ).all())

    detalle = defaultdict(list)
    por_tipo = defaultdict(dict)
    for gasto in gastos:
        moneda = monedas[gasto.moneda_id]
        tipo = gasto.tipo_gasto
        clasificacion = gasto.clasificacion
        destino = "NEGOCIO"
        if clasificacion in _OTROS_GASTOS:
            destino = "OTROS"
        elif clasificacion != "GASTO_OFICINA" and (
            gasto.id in compras_ids or gasto.entrada_inventario_id or tipo.nombre.upper() in _TIPOS_INVENTARIO
        ):
            destino = "INVENTARIO"
        elif tipo.categoria == "PRODUCCION" or tipo.nombre.upper() in _TIPOS_COSTO_PRODUCCION:
            destino = "PRODUCCION"
        nombre = CLASIFICACIONES_GASTO.get(clasificacion, tipo.nombre)
        detalle[(moneda, destino, nombre)].append(schemas.DetalleGastoMensual(
            id=gasto.id, fecha=gasto.fecha, descripcion=gasto.descripcion or tipo.nombre,
            tipo=tipo.nombre, monto=gasto.monto,
        ))
        if destino in ("NEGOCIO", "PRODUCCION"):
            categoria = "OPERATIVO"
            if destino == "PRODUCCION":
                categoria = "PRODUCCION"
            elif clasificacion == "IMPUESTO":
                categoria = "IMPUESTO"
            elif tipo.categoria in _CATEGORIAS_RESULTADO:
                categoria = tipo.categoria
            clave = (categoria, tipo.id)
            linea = por_tipo[moneda].setdefault(
                clave, schemas.LineaGastoInforme(tipo_id=tipo.id, nombre=tipo.nombre, monto=ZERO),
            )
            linea.monto += gasto.monto

    grupos = [
        schemas.GrupoGastosMensual(
            moneda=moneda, destino=destino, nombre=nombre, detalles=lineas,
            total=sum((linea.monto for linea in lineas), ZERO),
        )
        for (moneda, destino, nombre), lineas in detalle.items()
    ]
    grupos.sort(key=lambda grupo: (grupo.moneda, -grupo.total, grupo.nombre))
    resultado = {
        moneda: gastos_del_resultado(tipos)
        for moneda, tipos in por_tipo.items()
    }
    return grupos, resultado


def gastos_del_resultado(tipos: dict) -> schemas.GastosEstadoResultados:
    secciones = defaultdict(list)
    for (categoria, _), linea in tipos.items():
        secciones[categoria].append(linea)
    operativos = secciones["OPERATIVO"]
    administrativos = secciones["ADMINISTRATIVO"]
    financieros = secciones["FINANCIERO"]
    impuestos = secciones["IMPUESTO"]
    produccion = secciones["PRODUCCION"]
    return schemas.GastosEstadoResultados(
        operativos=operativos, administrativos=administrativos, financieros=financieros,
        impuestos=impuestos, produccion=produccion,
        total_gastos_operativos=sum((linea.monto for linea in operativos), ZERO),
        total_gastos_administrativos=sum((linea.monto for linea in administrativos), ZERO),
        total_financieros=sum((linea.monto for linea in financieros), ZERO),
        total_impuestos=sum((linea.monto for linea in impuestos), ZERO),
        total_gastos_produccion=sum((linea.monto for linea in produccion), ZERO),
        total_gastos=sum((linea.monto for linea in operativos + administrativos + financieros + impuestos), ZERO),
    )


def compras_del_mes(
    db: Session, desde: date, fin: date, monedas: dict[int, str],
) -> dict[str, schemas.ComprasEstadoResultados]:
    """Compras registradas; las de inventario sirven de referencia, no de costo de venta."""
    saldos = defaultdict(lambda: [ZERO, ZERO])
    for compra in db.query(Compra).options(selectinload(Compra.detalles)).filter(
        Compra.fecha >= desde, Compra.fecha < fin, Compra.estado == "RECIBIDA",
    ):
        saldos[monedas[compra.moneda_id]][compra.tipo_pago != "CONTADO"] += Decimal(str(compra.total))

    inicio_dt = datetime.combine(desde, datetime.min.time())
    fin_dt = datetime.combine(fin, datetime.min.time())
    for compra in db.query(CompraInventarioMultiple).filter(
        CompraInventarioMultiple.fecha >= inicio_dt, CompraInventarioMultiple.fecha < fin_dt,
    ):
        saldos["COP"][0] += compra.pagado_en_moneda_base
        saldos["COP"][1] += compra.saldo_en_moneda_base

    # Una compra agrupada o del módulo Compras ya contó por cabecera.
    for modelo in (MovimientoInventario, MovimientoProductoInventario):
        indicios_compra = [modelo.pagado_desde_metodo_caja_id.is_not(None), modelo.fiar.is_(True)]
        if modelo is MovimientoInventario:
            indicios_compra.append(modelo.gasto_id.is_not(None))
        consulta = db.query(modelo).filter(
            modelo.tipo == "ENTRADA", modelo.fecha >= inicio_dt, modelo.fecha < fin_dt,
            modelo.costo_unitario > 0,
            or_(modelo.referencia_tipo.is_(None), modelo.referencia_tipo == "ENTRADA_OFICINA"),
            or_(*indicios_compra),
        )
        if modelo is MovimientoProductoInventario:
            consulta = consulta.options(joinedload(modelo.producto))
        for movimiento in consulta:
            moneda_id = movimiento.producto.moneda_id if modelo is MovimientoProductoInventario else 1
            monto = movimiento.cantidad * movimiento.costo_unitario + (movimiento.llevada or ZERO)
            saldos[monedas[moneda_id or 1]][movimiento.fiar] += monto
    return {
        moneda: schemas.ComprasEstadoResultados(
            contado=contado, credito=credito, total_compras_brutas=contado + credito,
            total_mercancia=contado + credito,
        )
        for moneda, (contado, credito) in saldos.items()
    }
