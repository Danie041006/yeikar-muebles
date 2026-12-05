"""Eliminación de una entrada agrupada: stock, caja/gastos y deuda fiada."""
import uuid
from decimal import Decimal

import pytest
from sqlalchemy import text

from app.core.hora_ve import hoy_ve
from conftest import _firmar_token, _uniq, crear_proveedor


def _paola_headers(db):
    existe = db.execute(text("SELECT 1 FROM usuario WHERE nombre_usuario = 'Paola_Yeikar'")).first()
    if existe is None:
        pytest.skip("No existe Paola_Yeikar en la BD de pruebas.")
    return {"Authorization": f"Bearer {_firmar_token('Paola_Yeikar')}"}


def _compra_instalada(db):
    if db.execute(text("SELECT to_regclass('compra_inventario_multiple')")).scalar() is None:
        pytest.skip("La migración de compra múltiple no está aplicada.")


def _catalogos(db):
    return {
        row[0]
        for row in db.execute(text(
            "SELECT nombre FROM tipo_gasto WHERE nombre = ANY(:nombres)"
        ), {"nombres": ["COMPRA DE INSUMOS", "PAPELERIA DE OFICINA", "COMPRA INVENTARIO REVENTA"]}).fetchall()
    }


def _registrar_tipos_nuevos(db, cleaner, antes):
    filas = db.execute(text(
        "SELECT id, nombre FROM tipo_gasto WHERE nombre = ANY(:nombres)"
    ), {"nombres": ["COMPRA DE INSUMOS", "PAPELERIA DE OFICINA", "COMPRA INVENTARIO REVENTA"]}).fetchall()
    for tipo_id, nombre in filas:
        if nombre not in antes:
            cleaner.registrar("tipo_gasto", tipo_id)


def _crear_compra(client, db, cleaner, *, nombre_material, pagos):
    proveedor = crear_proveedor(client, cleaner)
    unidad_id = db.execute(text("SELECT id FROM unidad_medida ORDER BY id LIMIT 1")).scalar()
    ubicacion_id = db.execute(text("SELECT id FROM ubicacion WHERE activo = true ORDER BY id LIMIT 1")).scalar()
    if not unidad_id or not ubicacion_id:
        pytest.skip("Faltan unidad o ubicación en la BD de pruebas.")

    tipos_antes = _catalogos(db)
    payload = {
        "operacion_id": str(uuid.uuid4()),
        "fecha": str(hoy_ve()),
        "proveedor_id": proveedor["id"],
        "lineas": [{
            "tipo_item": "MATERIAL",
            "nuevo_material": {
                "nombre": nombre_material,
                "unidad_medida_id": int(unidad_id),
                "departamento": "PINTURA",
            },
            "cantidad": 2,
            "precio_unitario": 58000,
            "moneda_precio_id": 1,
            "ubicacion_id": int(ubicacion_id),
        }],
        "pagos": pagos,
    }
    respuesta = client.post("/api/v1/inventario/compra-multiple", json=payload, headers=_paola_headers(db))
    assert respuesta.status_code == 201, respuesta.text
    compra = respuesta.json()
    compra_id = compra["compra_id"]
    cleaner.registrar("compra_inventario_multiple", compra_id)
    if compra.get("cuenta_por_pagar_id"):
        cleaner.registrar("cuenta_por_pagar", compra["cuenta_por_pagar_id"])

    material_id = db.execute(text(
        "SELECT id FROM material WHERE upper(nombre) = upper(:nombre)"
    ), {"nombre": nombre_material}).scalar_one()
    cleaner.registrar("material", material_id)
    for inventario_id in db.execute(text(
        "SELECT id FROM inventario WHERE material_id = :id"
    ), {"id": material_id}).scalars():
        cleaner.registrar("inventario", inventario_id)
    for movimiento_id in db.execute(text(
        "SELECT id FROM movimiento_inventario WHERE referencia_tipo='COMPRA_INVENTARIO_MULTIPLE' AND referencia_id=:id"
    ), {"id": compra_id}).scalars():
        cleaner.registrar("movimiento_inventario", movimiento_id)
    for gasto_id in db.execute(text(
        "SELECT id FROM gasto WHERE entrada_inventario_id=:id"
    ), {"id": compra_id}).scalars():
        cleaner.registrar("gasto", gasto_id)
        for caja_id in db.execute(text(
            "SELECT id FROM movimiento_caja WHERE referencia=:ref"
        ), {"ref": f"Gasto #{gasto_id}"}).scalars():
            cleaner.registrar("movimiento_caja", caja_id)
    _registrar_tipos_nuevos(db, cleaner, tipos_antes)
    return compra, material_id, int(ubicacion_id)


def test_eliminar_entrada_fiada_revierte_stock_y_deuda(client, db, cleaner):
    _compra_instalada(db)
    compra, material_id, ubicacion_id = _crear_compra(
        client, db, cleaner, nombre_material=_uniq("borrar_fiado"), pagos=[],
    )
    assert compra["cuenta_por_pagar_id"]
    stock_antes = db.execute(text(
        "SELECT cantidad FROM inventario WHERE material_id=:m AND ubicacion_id=:u"
    ), {"m": material_id, "u": ubicacion_id}).scalar_one()
    assert Decimal(str(stock_antes)) == Decimal("2.00")

    respuesta = client.delete(
        f"/api/v1/inventario/entradas/{compra['compra_id']}",
        params={"motivo": "Compra registrada por error (prueba)", "version": compra.get("version", 1)},
        headers=_paola_headers(db),
    )
    assert respuesta.status_code == 204, respuesta.text

    assert db.execute(text("SELECT count(*) FROM compra_inventario_multiple WHERE id=:id"),
                     {"id": compra["compra_id"]}).scalar_one() == 0
    assert db.execute(text(
        "SELECT count(*) FROM movimiento_inventario "
        "WHERE referencia_tipo='COMPRA_INVENTARIO_MULTIPLE' AND referencia_id=:id"
    ), {"id": compra["compra_id"]}).scalar_one() == 0
    assert db.execute(text("SELECT count(*) FROM cuenta_por_pagar WHERE id=:id"),
                     {"id": compra["cuenta_por_pagar_id"]}).scalar_one() == 0
    assert db.execute(text("SELECT count(*) FROM gasto WHERE entrada_inventario_id=:id"),
                     {"id": compra["compra_id"]}).scalar_one() == 0
    assert Decimal(str(db.execute(text(
        "SELECT cantidad FROM inventario WHERE material_id=:m AND ubicacion_id=:u"
    ), {"m": material_id, "u": ubicacion_id}).scalar_one())) == Decimal("0.00")


def test_eliminar_entrada_pagada_revierte_caja_y_gasto(client, db, cleaner):
    _compra_instalada(db)
    cuenta_id = db.execute(text(
        "SELECT mc.id FROM metodo_caja mc JOIN moneda m ON m.id=mc.moneda_id "
        "WHERE mc.activo=true AND m.codigo='COP' ORDER BY mc.id LIMIT 1"
    )).scalar()
    if cuenta_id is None:
        pytest.skip("No hay cuenta COP para probar el pago.")
    compra, material_id, _ = _crear_compra(
        client, db, cleaner, nombre_material=_uniq("borrar_pagado"),
        pagos=[{"metodo_caja_id": int(cuenta_id), "monto": 116000}],
    )
    assert Decimal(str(compra["saldo_en_moneda_base"])) == Decimal("0.00")
    assert not compra.get("cuenta_por_pagar_id")
    gasto_ids = list(db.execute(text(
        "SELECT id FROM gasto WHERE entrada_inventario_id=:id"
    ), {"id": compra["compra_id"]}).scalars())
    assert len(gasto_ids) == 1
    caja_ids = list(db.execute(text(
        "SELECT id FROM movimiento_caja WHERE referencia=:ref"
    ), {"ref": f"Gasto #{gasto_ids[0]}"}).scalars())
    assert len(caja_ids) == 1

    respuesta = client.delete(
        f"/api/v1/inventario/entradas/{compra['compra_id']}",
        params={"motivo": "Compra cancelada con el proveedor (prueba)", "version": compra.get("version", 1)},
        headers=_paola_headers(db),
    )
    assert respuesta.status_code == 204, respuesta.text

    assert db.execute(text("SELECT count(*) FROM gasto WHERE id=ANY(:ids)"), {"ids": gasto_ids}).scalar_one() == 0
    assert db.execute(text("SELECT count(*) FROM movimiento_caja WHERE id=ANY(:ids)"), {"ids": caja_ids}).scalar_one() == 0
    assert Decimal(str(db.execute(text(
        "SELECT cantidad FROM inventario WHERE material_id=:id"
    ), {"id": material_id}).scalar_one())) == Decimal("0.00")
