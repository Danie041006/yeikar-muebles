"""Los equivalentes de documentos salen de tasas manuales de la operación."""
from datetime import date

from app.modules.tasas_cambio.model import TasaCambio
from conftest import ADMIN_HEADERS, crear_cotizacion, crear_cliente, crear_producto


def test_cotizacion_usd_sin_trm_guarda_ok(client, db, cleaner):
    """Cotización en USD con tasa default 1.0: el guardado NO se bloquea por
    falta de TRM (antes: error 'Indica la TRM...')."""
    cliente = crear_cliente(client, cleaner)
    prod = crear_producto(client, cleaner)
    cot = crear_cotizacion(
        client, cleaner, cliente["id"], prod["id"], 100.0, moneda_id=2, tasa_cambio=1.0,
    )
    assert cot["moneda_id"] == 2
    assert cot["tasa_cambio"] == 1  # marcador de captura nativa
    assert cot["total_en_moneda_base"] is None


def test_trm_registrada_no_sustituye_la_tasa_manual(client, db, cleaner):
    tasa = TasaCambio(
        moneda_origen_id=2, moneda_destino_id=1, valor=4200.0, fecha=date(2026, 11, 1),
    )
    db.add(tasa)
    db.commit()
    db.refresh(tasa)
    cleaner.registrar("tasa_cambio", tasa.id)

    cliente = crear_cliente(client, cleaner)
    prod = crear_producto(client, cleaner)
    cot = crear_cotizacion(
        client, cleaner, cliente["id"], prod["id"], 100.0, moneda_id=2, tasa_cambio=1.0,
    )
    assert cot["total_en_moneda_base"] is None
    manual = crear_cotizacion(
        client, cleaner, cliente["id"], prod["id"], 100.0, moneda_id=2, tasa_cambio=3300.0,
    )
    assert manual["total_en_moneda_base"] == 330000


def test_tasa_de_dos_pesos_por_dolar_no_se_guarda(client, cleaner):
    cliente = crear_cliente(client, cleaner)
    producto = crear_producto(client, cleaner)
    respuesta = client.post("/api/v1/cotizacion/", headers=ADMIN_HEADERS, json={
        "cliente_id": cliente["id"], "estado": "BORRADOR", "moneda_id": 2,
        "total_estimado": 100, "tasa_cambio": 2,
        "detalles": [{"producto_id": producto["id"], "cantidad": 1, "precio": 100}],
    })
    assert respuesta.status_code == 400
    assert "1 USD" in respuesta.json()["detail"]


def test_cotizacion_en_pesos_conserva_la_tasa_manual_de_un_renglon(client, cleaner):
    cliente = crear_cliente(client, cleaner)
    producto = crear_producto(client, cleaner)
    respuesta = client.post("/api/v1/cotizacion/", headers=ADMIN_HEADERS, json={
        "cliente_id": cliente["id"], "estado": "BORRADOR", "moneda_id": 1,
        "total_estimado": 330000, "tasas_renglones": {"USD": 3300},
        "detalles": [{
            "producto_id": producto["id"], "cantidad": 1, "precio": 330000,
            "costo_total": 200000, "costo_moneda_id": 1,
        }],
    })
    assert respuesta.status_code == 201, respuesta.text
    cotizacion = respuesta.json()
    cleaner.registrar("cotizacion", cotizacion["id"])
    assert cotizacion["tasas_renglones"] == {"USD": 3300}
    assert cotizacion["detalles"][0]["costo_moneda_id"] == 1
