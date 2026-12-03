"""Regresiones del cierre: libro, cartera histórica y moneda del costo."""

from datetime import date, datetime
from decimal import Decimal

from app.modules.catalogos.model import TipoGasto
from app.modules.clients.model import Client
from app.modules.gastos.model import Gasto
from app.modules.orders.model import Pedido
from app.modules.quotes.model import Cotizacion
from app.modules.reports import informe_mensual, libro_caja
from app.modules.reports.model import MetodoCaja, MovimientoCaja
from app.modules.sales.model import DescuentoVenta, DetalleVenta, Pago, Venta


def test_cierre_de_caja_cuadra_con_libro_y_distingue_traspasos(db, monkeypatch):
    monkeypatch.setattr(informe_mensual, "hoy_ve", lambda: date(2026, 12, 1))
    cuenta_pesos = MetodoCaja(codigo="test_cierre_cop", nombre="test Caja COP", moneda_id=1)
    cuenta_dolares = MetodoCaja(codigo="test_cierre_usd", nombre="test Caja USD", moneda_id=2)
    db.add_all([cuenta_pesos, cuenta_dolares])
    db.flush()
    movimientos = [
        (cuenta_pesos, date(2026, 10, 30), "APERTURA", 1000, None),
        (cuenta_pesos, date(2026, 11, 3), "ENTRADA", 650, None),
        (cuenta_pesos, date(2026, 11, 4), "SALIDA", 300, 123),
        (cuenta_dolares, date(2026, 11, 4), "ENTRADA", 1, 123),
        (cuenta_pesos, date(2026, 11, 30), "AJUSTE", -25, None),
        (cuenta_pesos, date(2026, 12, 1), "SALIDA", 200, None),
    ]
    db.add_all(MovimientoCaja(
        metodo_caja_id=cuenta.id, moneda_id=cuenta.moneda_id, fecha=fecha,
        tipo=tipo, monto=monto, transferencia_id=traspaso,
    ) for cuenta, fecha, tipo, monto, traspaso in movimientos)
    # Una cuenta antigua puede arrastrar una entrada en otra divisa.
    db.add(MovimientoCaja(
        metodo_caja_id=cuenta_pesos.id, moneda_id=2, fecha=date(2026, 11, 7), tipo="ENTRADA", monto=2,
    ))
    db.flush()

    cierre = informe_mensual.obtener_informe_mensual(db, "2026-11")
    pesos = next(c for c in cierre.saldos_caja if c.metodo_caja_id == cuenta_pesos.id and c.moneda == "COP")
    dolares = next(c for c in cierre.saldos_caja if c.metodo_caja_id == cuenta_dolares.id)
    libro = libro_caja.obtener_libro_caja(db, cuenta_pesos.id, cierre.desde, cierre.hasta, moneda_codigo="COP")

    assert pesos.saldo_inicial == 1000
    assert pesos.saldo == libro["saldo_final"] == 1325
    assert (pesos.entradas, pesos.salidas, pesos.ajustes) == (650, 300, -25)
    assert (pesos.traspasos_salida, dolares.traspasos_entrada, dolares.saldo) == (300, 1, 1)


def test_cartera_historica_y_resultado_usan_moneda_y_fecha_de_la_operacion(db, monkeypatch):
    monkeypatch.setattr(informe_mensual, "hoy_ve", lambda: date(2026, 12, 2))
    cliente = Client(nombre="test Cliente cierre", telefono="555")
    tipo = TipoGasto(nombre="test Gasto cierre", categoria="OPERATIVO")
    db.add_all([cliente, tipo])
    db.flush()
    cotizacion = Cotizacion(
        cliente_id=cliente.id, fecha=date(2026, 11, 20), estado="APROBADA", moneda_id=2, tasa_cambio=2,
    )
    db.add(cotizacion)
    db.flush()
    pedido = Pedido(cotizacion_id=cotizacion.id, cliente_id=cliente.id, fecha=cotizacion.fecha, estado="ENTREGADO")
    db.add(pedido)
    db.flush()
    venta = Venta(
        pedido_id=pedido.id, cliente_id=cliente.id, fecha=pedido.fecha,
        moneda_id=2, tasa_cambio=2, total=255, estado="PAGADA",
    )
    db.add(venta)
    db.flush()
    db.add_all([
        DetalleVenta(
            venta_id=venta.id, tipo_item="REVENTA", cantidad=1, precio=255,
            descripcion_especifica="test Producto", costo_unitario=Decimal("188.80"), costo_moneda_id=2,
        ),
        Pago(venta_id=venta.id, moneda_id=2, fecha=datetime(2026, 11, 20, 12), monto=50,
             monto_en_moneda_base=50, metodo_pago="EFECTIVO_USD"),
        Pago(venta_id=venta.id, moneda_id=2, fecha=datetime(2026, 12, 1, 12), monto=195,
             monto_en_moneda_base=195, metodo_pago="EFECTIVO_USD"),
        DescuentoVenta(venta_id=venta.id, moneda_id=2, fecha=datetime(2026, 11, 29), monto=10,
                       monto_en_moneda_base=10),
        Gasto(tipo_gasto_id=tipo.id, moneda_id=2, fecha=venta.fecha, monto=20, clasificacion="GASTO_FAMILIAR"),
        Gasto(tipo_gasto_id=tipo.id, moneda_id=2, fecha=venta.fecha, monto=5, clasificacion="GASTO_OFICINA"),
    ])
    db.flush()

    cierre = informe_mensual.obtener_informe_mensual(db, "2026-11")
    detalle = next(l for l in cierre.control_interno_ingresos.lineas if l.venta_id == venta.id)
    deuda = next(l for l in cierre.pendientes_de_pago.lineas if l.venta_id == venta.id)
    estado = next(e for e in cierre.estado_resultados_por_moneda if e.moneda == "USD")
    diciembre = informe_mensual.obtener_informe_mensual(db, "2026-12")

    assert detalle.tasa_cambio is None and detalle.precio_venta_en_base is None
    assert detalle.utilidad == Decimal("66.20")
    assert (deuda.pagado_en_moneda, deuda.descontado_en_moneda, deuda.saldo_en_moneda) == (50, 10, 195)
    assert all(linea.venta_id != venta.id for linea in diciembre.pendientes_de_pago.lineas)
    assert (estado.ventas.cantidad_credito, estado.ventas.cantidad_tasa_pendiente) == (1, 1)
    assert estado.gastos.total_gastos == 5
    assert estado.utilidad_periodo == Decimal("51.20")
