"""Cierre mensual en moneda nativa: caja, ventas, cartera y resultado."""

from calendar import monthrange
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core.hora_ve import hoy_ve
from app.core.tasas_manuales import tasa_cop_documento, tasas_del_documento
from app.modules.catalogos.model import Moneda
from app.modules.inventory.cierre import construir_cierre_inventario
from app.modules.inventory.model import MovimientoProductoInventario
from app.modules.orders.model import DetallePedido, Pedido
from app.modules.production.model import CostoProduccion, OrdenProduccion
from app.modules.quotes.model import Cotizacion
from app.modules.reports import schemas
from app.modules.reports.contabilidad_mensual import (
    ZERO,
    compras_del_mes,
    cuentas_por_pagar_al_corte,
    gastos_del_resultado,
    grupos_de_gastos,
    saldos_de_caja,
)
from app.modules.reports.model import ConceptoReporte, DevolucionVenta, ValorConceptoMensual
from app.modules.sales.cobros import monto_aplicado
from app.modules.sales.costos import costo_en_moneda_venta
from app.modules.sales.model import DescuentoVenta, DetalleVenta, Pago, Venta


def _nombre_detalle(detalle) -> str | None:
    if detalle.producto and detalle.producto.nombre:
        return detalle.producto.nombre
    if detalle.material and detalle.material.nombre:
        return detalle.material.nombre
    descripcion = detalle.descripcion_especifica or getattr(detalle, "observaciones", None)
    if descripcion and descripcion.strip():
        return descripcion.strip()
    if detalle.producto_id:
        return f"Producto #{detalle.producto_id}"
    if detalle.material_id:
        return f"Material #{detalle.material_id}"
    return None


def _texto_productos(origen) -> str:
    return ", ".join(f"{_nombre_detalle(detalle) or 'Ítem a medida'} x{detalle.cantidad:g}" for detalle in origen) or "—"


def _primer_texto_productos(*fuentes) -> str:
    primera = next((fuente for fuente in fuentes if fuente), ())
    con_nombre = next((fuente for fuente in fuentes if any(_nombre_detalle(d) for d in fuente)), primera)
    return _texto_productos(con_nombre)


def _cartera(
    db: Session, ventas: list[Venta], fin: date, monedas: dict[int, str],
) -> list[schemas.PendientePagoLinea]:
    lineas = []

    def agregar(pedido: Pedido, venta: Venta | None, total: Decimal, pagado: Decimal, descuento: Decimal) -> None:
        saldo = total - pagado - descuento
        if saldo <= Decimal("0.01"):
            return
        cotizacion = pedido.cotizacion
        moneda_id = venta.moneda_id if venta else (cotizacion.moneda_id if cotizacion else 1)
        moneda = monedas[moneda_id]
        tasa = tasa_cop_documento(moneda, venta.tasa_cambio if venta else (cotizacion.tasa_cambio if cotizacion else None))
        lineas.append(schemas.PendientePagoLinea(
            pedido_id=pedido.id, venta_id=venta.id if venta else None,
            cliente_id=pedido.cliente_id, cliente=pedido.cliente.nombre, moneda=moneda,
            fecha=venta.fecha if venta else pedido.fecha, estado_pedido=pedido.estado,
            estado_venta=("ABONADA" if pagado or descuento else "PENDIENTE") if venta else None,
            producto=_primer_texto_productos(
                venta.detalles if venta else (), pedido.detalles, cotizacion.detalles if cotizacion else (),
            ),
            total_en_base=total * tasa if tasa is not None else None,
            pagado_en_base=pagado * tasa if tasa is not None else None,
            saldo_en_base=saldo * tasa if tasa is not None else None,
            total_en_moneda=total, pagado_en_moneda=pagado,
            descontado_en_moneda=descuento, saldo_en_moneda=saldo,
        ))

    for venta in ventas:
        pagado = sum((monto_aplicado(pago) for pago in venta.pagos if pago.fecha.date() < fin), ZERO)
        descuento = sum((d.monto_en_moneda_base for d in venta.descuentos if d.fecha.date() < fin), ZERO)
        agregar(venta.pedido, venta, venta.total, pagado, descuento)

    sin_facturar = (
        db.query(Pedido).outerjoin(Venta, Venta.pedido_id == Pedido.id)
        .filter(
            Pedido.fecha < fin, Pedido.estado.in_(("APROBADO", "PRODUCCION", "TERMINADO", "ENTREGADO")),
            or_(Venta.id.is_(None), Venta.fecha >= fin),
        )
        .options(joinedload(Pedido.cliente), selectinload(Pedido.detalles))
        .all()
    )
    for pedido in sin_facturar:
        detalles = pedido.detalles or (pedido.cotizacion.detalles if pedido.cotizacion else ())
        total = sum((d.precio * d.cantidad for d in detalles), ZERO)
        agregar(pedido, None, total, ZERO, ZERO)
    return sorted(lineas, key=lambda linea: (linea.fecha, linea.pedido_id))


def _clave_detalle(detalle) -> tuple:
    return (
        detalle.tipo_item, detalle.producto_id, detalle.material_id,
        detalle.descripcion_especifica, detalle.cantidad, detalle.precio, detalle.es_obsequio,
    )


def _costos_del_mes(
    db: Session, ventas: list[Venta], fin: date,
) -> tuple[
    dict[int, Decimal],
    dict[tuple[int, int], tuple[Decimal | None, int]],
    dict[int, str],
]:
    """Recupera costos de taller e inventario trazables a las ventas.

    El tercer mapa explica por qué falta un costo de producción: no es lo
    mismo una orden abierta al corte que una finalizada sin materiales/mano de
    obra registrados. El reporte no inventa el dato en ninguno de los casos.
    """
    ordenes = defaultdict(list)
    for orden, costo in (
        db.query(OrdenProduccion, CostoProduccion.costo_total)
        .join(DetallePedido, DetallePedido.id == OrdenProduccion.detalle_pedido_id)
        .outerjoin(CostoProduccion, CostoProduccion.orden_produccion_id == OrdenProduccion.id)
        .filter(DetallePedido.pedido_id.in_([venta.pedido_id for venta in ventas]))
    ):
        ordenes[orden.detalle_pedido_id].append((orden, costo))

    costos_orden = {}
    motivos_orden = {}
    for detalle_id, filas in ordenes.items():
        completo = True
        motivo = None
        for orden, costo in filas:
            if orden.estado != "FINALIZADA":
                completo = False
                if motivo is None:
                    motivo = (
                        "Orden en producción al corte"
                        if orden.estado == "EN_PRODUCCION"
                        else "Orden pendiente de iniciar al corte"
                        if orden.estado == "PENDIENTE"
                        else "Orden de producción abierta al corte"
                    )
            elif not orden.fecha_fin or orden.fecha_fin >= fin:
                completo = False
                if motivo is None:
                    motivo = "Orden finalizada después del corte"
            elif not costo:
                completo = False
                if motivo is None:
                    motivo = "Orden finalizada sin costos registrados"
        if completo:
            costos_orden[detalle_id] = sum((costo for _, costo in filas), ZERO)
        elif motivo:
            motivos_orden[detalle_id] = motivo

    movimientos = defaultdict(list)
    for mov in (
        db.query(MovimientoProductoInventario).options(joinedload(MovimientoProductoInventario.producto))
        .filter(
            MovimientoProductoInventario.referencia_tipo == "VENTA",
            MovimientoProductoInventario.tipo == "SALIDA",
            MovimientoProductoInventario.referencia_id.in_([venta.id for venta in ventas]),
        )
    ):
        movimientos[mov.referencia_id, mov.producto_id].append(mov)
    costos_stock = {}
    cantidades = defaultdict(Decimal)
    for venta in ventas:
        for detalle in venta.detalles:
            if detalle.tipo_item == "REVENTA" and detalle.producto_id:
                cantidades[venta.id, detalle.producto_id] += detalle.cantidad
    for clave, filas in movimientos.items():
        cantidad = sum((fila.cantidad for fila in filas), ZERO)
        costo = None
        if cantidad and cantidad == cantidades[clave] and all(fila.costo_unitario for fila in filas):
            costo = sum((fila.costo_unitario * fila.cantidad for fila in filas), ZERO) / cantidad
        costos_stock[clave] = (costo, filas[0].producto.moneda_id or 1)
    return costos_orden, costos_stock, motivos_orden


def _lineas_venta(
    db: Session, ventas: list[Venta], devoluciones: list[DevolucionVenta], fin: date, monedas: dict[int, str],
) -> list[schemas.LineaIngresoInforme]:
    if ventas:
        costos_orden, costos_stock, motivos_orden = _costos_del_mes(db, ventas, fin)
    else:
        costos_orden, costos_stock, motivos_orden = {}, {}, {}
    lineas = []
    for venta in ventas:
        moneda = monedas[venta.moneda_id]
        cotizacion = venta.pedido.cotizacion
        tasas_cop = tasas_del_documento(
            monedas, venta.moneda_id, venta.tasa_cambio, cotizacion.tasas_renglones if cotizacion else None,
        )
        tasa = tasas_cop.get(venta.moneda_id)
        detalles_pedido = {_clave_detalle(detalle): detalle.id for detalle in venta.pedido.detalles}
        unicos = Counter(_clave_detalle(detalle) for detalle in venta.pedido.detalles)
        for detalle in venta.detalles:
            clave = _clave_detalle(detalle)
            moneda_costo_id = detalle.costo_moneda_id or (1 if detalle.tipo_item == "INSUMO" else None)
            costo_unitario = detalle.costo_unitario if moneda_costo_id else None
            if detalle.costo_unitario is None:
                motivo = "Costo sin registrar en la venta"
            elif detalle.costo_unitario == 0 and detalle.tipo_item != "SERVICIO":
                motivo = "Costo en cero sin verificar"
            elif moneda_costo_id is None:
                motivo = "Moneda del costo sin identificar"
            else:
                motivo = "Costo pendiente de verificar"

            if detalle.tipo_item in ("FABRICADO", "REPARACION"):
                detalle_id = detalles_pedido.get(clave)
                costo_total = costos_orden.get(detalle_id) if detalle_id is not None else None
                if detalle_id is None:
                    motivo = "Sin orden de producción registrada"
                elif unicos[clave] != 1:
                    motivo = "Renglón repetido: no se puede asignar el costo de producción"
                elif costo_total is None:
                    motivo = motivos_orden.get(detalle_id, "Sin orden de producción registrada")
                costo_unitario = costo_total / detalle.cantidad if costo_total and unicos[clave] == 1 else None
                moneda_costo_id = 1
            elif (venta.id, detalle.producto_id) in costos_stock:
                costo_unitario, moneda_stock_id = costos_stock[venta.id, detalle.producto_id]
                moneda_costo_id = detalle.costo_moneda_id or moneda_stock_id
                motivo = "Costo de inventario incompleto"

            if costo_unitario == 0 and detalle.tipo_item != "SERVICIO":
                costo_unitario = None
                if detalle.tipo_item not in ("FABRICADO", "REPARACION") and (
                    venta.id, detalle.producto_id
                ) not in costos_stock:
                    motivo = "Costo en cero sin verificar"
            if costo_unitario is not None and moneda_costo_id:
                costo_unitario = costo_en_moneda_venta(costo_unitario, moneda_costo_id, venta.moneda_id, tasas_cop)
                motivo = "Falta la tasa confirmada para convertir el costo"
            precio = detalle.precio * detalle.cantidad
            costo = (costo_unitario * detalle.cantidad).quantize(Decimal("0.01")) if costo_unitario is not None else None
            utilidad = precio - costo if costo is not None else None
            lineas.append(schemas.LineaIngresoInforme(
                venta_id=venta.id, fecha=venta.fecha, cliente=venta.cliente.nombre,
                cantidad=detalle.cantidad, producto=_nombre_detalle(detalle) or "Ítem a medida",
                costo_unitario=costo_unitario, precio_costo=costo, utilidad=utilidad,
                porcentaje_ganancia=utilidad / costo * 100 if costo else None,
                precio_venta=precio, descuento=(detalle.descuento or ZERO) * detalle.cantidad,
                moneda=moneda, tasa_cambio=tasa, precio_venta_en_base=precio * tasa if tasa is not None else None,
                es_devolucion=False, costo_pendiente=motivo if costo is None else None,
            ))
        if not venta.detalles:
            lineas.append(schemas.LineaIngresoInforme(
                venta_id=venta.id, fecha=venta.fecha, cliente=venta.cliente.nombre,
                cantidad=Decimal("1"), producto="Venta sin detalle de producto", porcentaje_ganancia=None,
                precio_venta=venta.total, descuento=ZERO, moneda=moneda, tasa_cambio=tasa,
                precio_venta_en_base=venta.total * tasa if tasa is not None else None,
                es_devolucion=False, costo_pendiente="Venta sin desglose de costo",
            ))
    for devolucion in devoluciones:
        moneda = monedas[devolucion.moneda_id]
        tasa = tasa_cop_documento(moneda, devolucion.tasa_cambio)
        monto = -devolucion.monto_devuelto
        lineas.append(schemas.LineaIngresoInforme(
            venta_id=devolucion.venta_id, fecha=devolucion.fecha, cliente=devolucion.venta.cliente.nombre,
            cantidad=-devolucion.cantidad, producto=f"Devolución · {devolucion.motivo or 'Sin motivo registrado'}",
            costo_unitario=ZERO, precio_costo=ZERO, utilidad=monto, porcentaje_ganancia=None,
            precio_venta=monto, descuento=ZERO, moneda=moneda, tasa_cambio=tasa,
            precio_venta_en_base=monto * tasa if tasa is not None else None, es_devolucion=True,
        ))
    return sorted(lineas, key=lambda linea: (linea.fecha, linea.venta_id))


def _agrupar_caja(saldos: list[schemas.LineaSaldoCajaInforme]) -> dict[str, schemas.ResumenMoneda]:
    resumen = {}
    for cuenta in saldos:
        fila = resumen.setdefault(cuenta.moneda, schemas.ResumenMoneda(moneda=cuenta.moneda))
        fila.saldo_inicial += cuenta.saldo_inicial
        fila.ingresos += cuenta.entradas
        fila.egresos += cuenta.salidas
        fila.disponible += cuenta.saldo
        fila.ajustes += cuenta.ajustes
        fila.traspasos_entrada += cuenta.traspasos_entrada
        fila.traspasos_salida += cuenta.traspasos_salida
    return resumen


def _ventas_periodo(
    ventas: list[Venta], descuentos: list[DescuentoVenta], devoluciones: list[DevolucionVenta],
    monedas: dict[int, str],
) -> dict[str, schemas.VentasEstadoResultados]:
    acumulados = {}

    def fila(codigo):
        return acumulados.setdefault(codigo, schemas.VentasEstadoResultados(
            contado=ZERO, credito=ZERO, extraordinarias=ZERO,
            devoluciones=ZERO, descuentos=ZERO, total_ventas_netas=ZERO,
        ))

    for venta in ventas:
        codigo = monedas[venta.moneda_id]
        resumen = fila(codigo)
        al_vender = sum((monto_aplicado(p) for p in venta.pagos if p.fecha.date() <= venta.fecha), ZERO)
        al_vender += sum((d.monto_en_moneda_base for d in venta.descuentos if d.fecha.date() <= venta.fecha), ZERO)
        if al_vender >= venta.total - Decimal("0.01"):
            resumen.contado += venta.total
            resumen.cantidad_contado += 1
        else:
            resumen.credito += venta.total
            resumen.cantidad_credito += 1
        resumen.cantidad_tasa_pendiente += int(tasa_cop_documento(codigo, venta.tasa_cambio) is None)
    for descuento in descuentos:
        fila(monedas[descuento.venta.moneda_id]).descuentos += descuento.monto_en_moneda_base
    for devolucion in devoluciones:
        fila(monedas[devolucion.moneda_id]).devoluciones += devolucion.monto_devuelto
    for resumen in acumulados.values():
        resumen.total_ventas_netas = resumen.contado + resumen.credito - resumen.descuentos - resumen.devoluciones
    return acumulados


def _totales_control(codigo: str, lineas: list[schemas.LineaIngresoInforme]) -> schemas.TotalesPorMonedaInforme:
    completos = all(linea.precio_costo is not None for linea in lineas)
    return schemas.TotalesPorMonedaInforme(
        moneda=codigo, precio_venta=sum((linea.precio_venta for linea in lineas), ZERO),
        descuentos=sum((linea.descuento for linea in lineas), ZERO),
        precio_costo=sum((linea.precio_costo for linea in lineas), ZERO) if completos else None,
        utilidad=sum((linea.utilidad for linea in lineas), ZERO) if completos else None,
        precio_venta_en_base=(
            sum((linea.precio_venta_en_base for linea in lineas), ZERO)
            if all(linea.precio_venta_en_base is not None for linea in lineas) else None
        ),
    )


def obtener_informe_mensual(db: Session, mes: str) -> schemas.InformeMensualResponse:
    """Lee todas las cifras con el mismo corte en hora de Venezuela."""
    desde = date.fromisoformat(f"{mes}-01")
    if desde in (date(1, 1, 1), date(9999, 12, 1)):
        raise ValueError("El mes no permite establecer el período de comparación o el cierre.")
    hoy = hoy_ve()
    ultimo = desde.replace(day=monthrange(desde.year, desde.month)[1])
    en_curso = desde <= hoy <= ultimo
    hasta = hoy if en_curso else ultimo
    fin = hasta + timedelta(days=1)
    anterior = (desde - timedelta(days=1)).replace(day=1)
    fin_dt = datetime.combine(fin, time.min)
    anterior_dt = datetime.combine(anterior, time.min)
    monedas = dict(db.query(Moneda.id, Moneda.codigo).all())

    ventas = (
        db.query(Venta)
        .filter(Venta.fecha < fin, Venta.estado.notin_(("ANULADA", "CANCELADA")))
        .options(
            joinedload(Venta.cliente),
            joinedload(Venta.pedido).joinedload(Pedido.cliente),
            joinedload(Venta.pedido).selectinload(Pedido.detalles),
            joinedload(Venta.pedido).joinedload(Pedido.cotizacion).selectinload(Cotizacion.detalles),
            selectinload(Venta.detalles).joinedload(DetalleVenta.producto),
            selectinload(Venta.detalles).joinedload(DetalleVenta.material),
            selectinload(Venta.pagos.and_(Pago.fecha < fin_dt)),
            selectinload(Venta.descuentos.and_(DescuentoVenta.fecha < fin_dt)),
        )
        .populate_existing()
        .all()
    )
    ventas_mes = [venta for venta in ventas if venta.fecha >= desde]
    devoluciones = db.query(DevolucionVenta).filter(
        DevolucionVenta.fecha >= anterior, DevolucionVenta.fecha < fin,
    ).all()
    devoluciones_mes = [devolucion for devolucion in devoluciones if devolucion.fecha >= desde]
    descuentos = [d for venta in ventas for d in venta.descuentos if anterior <= d.fecha.date() < fin]
    pagos = db.query(Pago).filter(Pago.fecha >= anterior_dt, Pago.fecha < fin_dt, Pago.tipo == "COBRO").all()
    ventas_resumen = _ventas_periodo(
        ventas_mes, [d for d in descuentos if d.fecha.date() >= desde], devoluciones_mes, monedas,
    )
    lineas = _lineas_venta(db, ventas_mes, devoluciones_mes, fin, monedas)
    lineas_por_moneda = defaultdict(list)
    for linea in lineas:
        lineas_por_moneda[linea.moneda].append(linea)
    totales_control = {
        codigo: _totales_control(codigo, filas) for codigo, filas in lineas_por_moneda.items()
    }
    saldos = saldos_de_caja(db, desde, fin, monedas)
    resumen = _agrupar_caja(saldos)
    gastos, gastos_resultado = grupos_de_gastos(db, desde, fin, monedas)
    compras = compras_del_mes(db, desde, fin, monedas)
    por_cobrar = _cartera(db, ventas, fin, monedas)
    por_pagar = cuentas_por_pagar_al_corte(db, fin, monedas)
    valores = db.query(ValorConceptoMensual).join(ConceptoReporte).options(
        joinedload(ValorConceptoMensual.concepto),
    ).filter(ValorConceptoMensual.mes == mes, ConceptoReporte.seccion == "INVENTARIO").all()
    cierre_inventario = construir_cierre_inventario(
        db, mes=mes, desde=desde, hasta=hasta, en_curso=en_curso,
    )

    def fila(codigo: str) -> schemas.ResumenMoneda:
        return resumen.setdefault(codigo, schemas.ResumenMoneda(moneda=codigo))

    comparacion = _agrupar_caja(saldos_de_caja(db, anterior, desde, monedas))
    ventas_anterior = _ventas_periodo(
        [venta for venta in ventas if anterior <= venta.fecha < desde],
        [d for d in descuentos if d.fecha.date() < desde],
        [dev for dev in devoluciones if dev.fecha < desde], monedas,
    )
    for codigo, resultado in ventas_anterior.items():
        comparacion.setdefault(codigo, schemas.ResumenMoneda(moneda=codigo)).vendido = resultado.total_ventas_netas
    for pago in pagos:
        codigo = monedas[pago.moneda_id]
        if pago.fecha.date() >= desde:
            fila(codigo).cobrado += pago.monto
        else:
            comparacion.setdefault(codigo, schemas.ResumenMoneda(moneda=codigo)).cobrado += pago.monto
    for grupo in gastos:
        fila(grupo.moneda).gastos_registrados += grupo.total
    for deuda in por_cobrar:
        fila(deuda.moneda).por_cobrar += deuda.saldo_en_moneda
    for deuda in por_pagar:
        fila(deuda.moneda).por_pagar += deuda.saldo

    def orden(codigo: str):
        return codigo != "COP", codigo

    codigos = sorted({"COP"} | set(resumen) | set(ventas_resumen) | set(compras) | {
        monedas[valor.moneda_id] for valor in valores
    }, key=orden)
    estados = []
    for codigo in codigos:
        controles = totales_control.get(codigo) or _totales_control(codigo, [])
        ventas_estado = ventas_resumen.get(codigo) or schemas.VentasEstadoResultados(
            contado=ZERO, credito=ZERO, extraordinarias=ZERO, devoluciones=ZERO,
            descuentos=ZERO, total_ventas_netas=ZERO,
        )
        gasto = gastos_resultado.get(codigo) or gastos_del_resultado({})
        inventario = [valor for valor in valores if monedas[valor.moneda_id] == codigo]

        def corte(campo: str) -> list[schemas.LineaValorConcepto]:
            return [schemas.LineaValorConcepto(
                concepto_id=valor.concepto_id, nombre=valor.concepto.nombre,
                valor=getattr(valor, campo), moneda=codigo,
            ) for valor in inventario]

        utilidad_bruta = (
            ventas_estado.total_ventas_netas - controles.precio_costo
            if controles.precio_costo is not None else None
        )
        utilidad = utilidad_bruta - gasto.total_gastos if utilidad_bruta is not None else None
        estados.append(schemas.EstadoPorMoneda(
            moneda=codigo, ventas=ventas_estado, gastos=gasto,
            inventarios_iniciales=corte("valor_inicial"), inventarios_finales=corte("valor_final"),
            total_inventarios_iniciales=sum((valor.valor_inicial for valor in inventario), ZERO),
            total_inventarios_finales=sum((valor.valor_final for valor in inventario), ZERO),
            corte_registrado=bool(inventario),
            compras=compras.get(codigo) or schemas.ComprasEstadoResultados(
                contado=ZERO, credito=ZERO, total_compras_brutas=ZERO, total_mercancia=ZERO,
            ),
            compras_netas=controles.precio_costo, utilidad_bruta=utilidad_bruta, utilidad_periodo=utilidad,
            costos_pendientes=sum(linea.costo_pendiente is not None for linea in lineas_por_moneda[codigo]),
        ))
        fila(codigo).vendido = ventas_estado.total_ventas_netas
        fila(codigo).utilidad = utilidad

    cop = resumen["COP"]
    control_cop = totales_control.get("COP") or _totales_control("COP", [])
    return schemas.InformeMensualResponse(
        mes=mes, desde=desde, hasta=hasta, en_curso=en_curso,
        resumen=schemas.ResumenMes(
            ingresos=cop.ingresos, egresos=cop.egresos, disponible=cop.disponible,
            por_moneda=[resumen[codigo] for codigo in codigos],
        ),
        control_interno_ingresos=schemas.ControlInternoIngresos(
            lineas=lineas, totales=schemas.TotalesIngresoInforme(**control_cop.model_dump(exclude={"moneda"})),
            totales_por_moneda=[totales_control[codigo] for codigo in sorted(totales_control, key=orden)],
        ),
        estado_resultados=schemas.EstadoResultados(**estados[0].model_dump()),
        estado_resultados_por_moneda=estados, saldos_caja=saldos, gastos_por_clasificacion=gastos,
        cierre_inventario=cierre_inventario,
        pendientes_de_pago=schemas.PendientesDePagoInforme(
            lineas=por_cobrar, total_pendiente=cop.por_cobrar,
            total_pendiente_por_moneda=[
                schemas.SaldoPorMoneda(moneda=codigo, saldo=resumen[codigo].por_cobrar)
                for codigo in codigos if resumen[codigo].por_cobrar
            ],
        ),
        cuentas_por_pagar=por_pagar,
        comparacion=schemas.ComparacionMensual(
            mes=anterior.strftime("%Y-%m"), por_moneda=[comparacion[codigo] for codigo in sorted(comparacion, key=orden)],
        ),
    )
