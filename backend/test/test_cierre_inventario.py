"""Cierre de inventario de reventa/plásticos al corte del mes.

Verifica:
  1. Replay del kardex (ENTRADA/SALIDA/AJUSTE) y valor a costo y venta.
  2. Movimientos posteriores al corte no alteran el cierre histórico.
  3. Separación por moneda y productos sin costo.
  4. El mes en curso usa el stock real (no el replay) y avisa diferencias.
  5. Endpoint /inventario/cierre.

Ejecutar: pytest test/test_cierre_inventario.py -v
"""

import os
import sys
from datetime import date
from decimal import Decimal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from conftest import ADMIN_HEADERS, _uniq


def _catalogo(db):
    from app.modules.catalogos.model import Moneda, TipoProducto, Ubicacion

    tipo = db.query(TipoProducto).first()
    ubicacion = db.query(Ubicacion).first()
    usd = db.query(Moneda).filter(Moneda.codigo == "USD").first()
    cop = db.query(Moneda).filter(Moneda.codigo == "COP").first()
    assert tipo and ubicacion and usd and cop, "Catálogos mínimos no disponibles"
    return tipo.id, ubicacion.id, usd.id, cop.id


def _categoria(db, cleaner, nombre, parent_id=None):
    from app.modules.catalogos.model import CategoriaInventario

    cat = CategoriaInventario(
        nombre=_uniq(nombre), tipo="PRODUCTO", orden=0, parent_id=parent_id,
    )
    db.add(cat)
    db.commit()
    db.refresh(cat)
    cleaner.registrar("categoria_inventario", cat.id)
    return cat


def _producto(db, cleaner, *, nombre, tipo_id, moneda_id, categoria_id=None,
              costo=None, venta=None):
    from app.modules.productos.model import Producto

    prod = Producto(
        nombre=_uniq(nombre),
        tipo_producto_id=tipo_id,
        es_reventa=True,
        moneda_id=moneda_id,
        categoria_inventario_id=categoria_id,
        precio_costo_base=Decimal(str(costo)) if costo is not None else None,
        precio_venta_base=Decimal(str(venta)) if venta is not None else None,
        stock_minimo=0,
    )
    db.add(prod)
    db.commit()
    db.refresh(prod)
    cleaner.registrar("producto", prod.id)
    return prod


def _movimiento(db, producto_id, ubicacion_id, tipo, cantidad, fecha, costo=None):
    from app.modules.inventory import schemas as inventario_schemas
    from app.modules.inventory import service as inventario_service

    inventario_service.registrar_movimiento_producto(
        db,
        inventario_schemas.MovimientoProductoCreate(
            producto_id=producto_id,
            ubicacion_id=ubicacion_id,
            tipo=tipo,
            cantidad=Decimal(str(cantidad)),
            costo_unitario=Decimal(str(costo)) if costo is not None else None,
            fecha=fecha,
        ),
    )
    db.commit()


def _item(cierre, producto_id):
    for moneda in cierre.por_moneda:
        for grupo in moneda.grupos:
            for sub in grupo.subgrupos:
                for item in sub.items:
                    if item.producto_id == producto_id:
                        return item
    return None


def test_cierre_reconstruye_stock_ajuste_y_valoriza(db, cleaner):
    from app.modules.inventory.cierre import obtener_cierre_inventario

    tipo_id, ubicacion_id, usd_id, _ = _catalogo(db)
    raiz = _categoria(db, cleaner, "electro")
    sub = _categoria(db, cleaner, "neveras", parent_id=raiz.id)
    prod = _producto(
        db, cleaner, nombre="nevera", tipo_id=tipo_id, moneda_id=usd_id,
        categoria_id=sub.id, costo=100, venta=150,
    )

    _movimiento(db, prod.id, ubicacion_id, "ENTRADA", 10, date(2026, 1, 5), 100)
    _movimiento(db, prod.id, ubicacion_id, "SALIDA", 2, date(2026, 1, 15))
    # AJUSTE fija el stock al conteo físico (no es un delta): 7.
    _movimiento(db, prod.id, ubicacion_id, "AJUSTE", 7, date(2026, 1, 20))
    # Movimientos posteriores al corte de enero: no deben afectar el cierre.
    _movimiento(db, prod.id, ubicacion_id, "ENTRADA", 5, date(2026, 2, 2), 200)
    _movimiento(db, prod.id, ubicacion_id, "SALIDA", 1, date(2026, 2, 10))

    enero = obtener_cierre_inventario(db, "2026-01")
    item = _item(enero, prod.id)
    assert item is not None
    assert item.cantidad == Decimal("7.00")
    assert item.costo_unitario == Decimal("100.00")
    assert item.valor_costo == Decimal("700.00")
    assert item.precio_venta == Decimal("150.00")
    assert item.valor_venta == Decimal("1050.00")
    assert item.categoria == raiz.nombre
    assert item.subcategoria == sub.nombre
    assert not item.sin_costo

    febrero = obtener_cierre_inventario(db, "2026-02")
    item_feb = _item(febrero, prod.id)
    assert item_feb is not None
    assert item_feb.cantidad == Decimal("11.00")  # 7 + 5 - 1
    assert item_feb.costo_unitario == Decimal("200.00")  # último costo al corte
    assert item_feb.valor_costo == Decimal("2200.00")


def test_cierre_separa_monedas_y_marca_sin_costo(db, cleaner):
    from app.modules.inventory.cierre import obtener_cierre_inventario

    tipo_id, ubicacion_id, usd_id, cop_id = _catalogo(db)
    usd = _producto(
        db, cleaner, nombre="usd", tipo_id=tipo_id, moneda_id=usd_id,
        costo=50, venta=80,
    )
    cop = _producto(
        db, cleaner, nombre="cop", tipo_id=tipo_id, moneda_id=cop_id,
        costo=None, venta=1500,
    )
    _movimiento(db, usd.id, ubicacion_id, "ENTRADA", 2, date(2026, 3, 1), 50)
    # Entrada sin costo: el cierre lo marca "sin costo" y no inventa el dato.
    _movimiento(db, cop.id, ubicacion_id, "ENTRADA", 3, date(2026, 3, 1))

    cierre = obtener_cierre_inventario(db, "2026-03")
    monedas = {m.moneda: m for m in cierre.por_moneda}
    assert {"USD", "COP"} <= set(monedas)

    item_usd = _item(cierre, usd.id)
    assert item_usd.valor_costo == Decimal("100.00")
    assert item_usd.valor_venta == Decimal("160.00")

    item_cop = _item(cierre, cop.id)
    assert item_cop.sin_costo is True
    assert item_cop.valor_costo is None
    assert item_cop.valor_venta == Decimal("4500.00")
    assert monedas["COP"].productos_sin_costo >= 1
    # La moneda del producto manda: no se mezclan los totales.
    assert monedas["COP"].total_costo == sum(
        (s.total_costo for g in monedas["COP"].grupos for s in g.subgrupos), Decimal("0")
    )


def test_cierre_mes_en_curso_usa_stock_real_y_avisa_diferencia(db, cleaner):
    from app.modules.inventory.cierre import obtener_cierre_inventario
    from app.modules.inventory.model import ProductoInventario
    from app.core.hora_ve import hoy_ve

    tipo_id, ubicacion_id, usd_id, _ = _catalogo(db)
    prod = _producto(
        db, cleaner, nombre="ajuste_real", tipo_id=tipo_id, moneda_id=usd_id,
        costo=10, venta=20,
    )
    _movimiento(db, prod.id, ubicacion_id, "ENTRADA", 5, hoy_ve(), 10)

    # Simula una corrección manual de stock sin movimiento (dato legacy).
    fila = db.query(ProductoInventario).filter(
        ProductoInventario.producto_id == prod.id,
        ProductoInventario.ubicacion_id == ubicacion_id,
    ).first()
    fila.cantidad = Decimal("3")
    db.commit()

    cierre = obtener_cierre_inventario(db, hoy_ve().strftime("%Y-%m"))
    assert cierre.en_curso is True
    item = _item(cierre, prod.id)
    assert item.cantidad == Decimal("3.00")
    assert item.valor_costo == Decimal("30.00")
    assert prod.nombre in cierre.productos_con_diferencia
    assert cierre.diferencias_kardex >= 1


def test_endpoint_cierre_inventario(client, db, cleaner):
    tipo_id, ubicacion_id, usd_id, _ = _catalogo(db)
    prod = _producto(
        db, cleaner, nombre="endpoint", tipo_id=tipo_id, moneda_id=usd_id,
        costo=25, venta=40,
    )
    _movimiento(db, prod.id, ubicacion_id, "ENTRADA", 4, date(2026, 4, 10), 25)

    r = client.get("/api/v1/inventario/cierre?mes=2026-04", headers=ADMIN_HEADERS)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["mes"] == "2026-04"
    item = next(
        item
        for moneda in body["por_moneda"]
        for grupo in moneda["grupos"]
        for sub in grupo["subgrupos"]
        for item in sub["items"]
        if item["producto_id"] == prod.id
    )
    assert item["cantidad"] in (4, "4.00", "4")
    assert float(item["valor_costo"]) == 100.0
