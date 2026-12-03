from sqlalchemy.orm import Session
from sqlalchemy import func, orm as sa_orm
from typing import List, Dict, Optional
from decimal import Decimal, ROUND_HALF_UP
from datetime import datetime, date

from app.modules.sales.model import Pago, Venta, DetalleVenta
from app.modules.sales.cobros import monto_aplicado
from app.modules.gastos.model import Gasto
from app.modules.catalogos.model import Moneda, UnidadMedida
from app.modules.productos.model import Producto
from app.modules.production.model import CostoProduccion, OrdenProduccion
from app.modules.orders.model import DetallePedido
from app.modules.inventory.model import Inventario
from app.modules.reports import schemas, model
from app.modules.reports.informe_mensual import (
    _nombre_detalle as _nombre_detalle,
    _primer_texto_productos as _primer_texto_productos,
    _texto_productos as _texto_productos,
    obtener_informe_mensual as obtener_informe_mensual,
)
from app.modules.tasas_cambio.service import obtener_tasa_moneda_a_cop
from app.modules.tasas_cambio.model import TasaCambio
from app.modules.auditoria.service import record_event
from app.modules.cuentas_por_pagar.model import CuentaPorPagar, PagoCuentaPorPagar
from app.modules.users.model import Usuario
from app.core.hora_ve import hoy_ve

def obtener_pnl(db: Session, mes: str) -> schemas.PnLResponse:
    """Proyección del mismo resultado que usa el Informe Mensual."""
    detalles = []
    for estado in obtener_informe_mensual(db, mes).estado_resultados_por_moneda:
        ventas = estado.ventas.total_ventas_netas
        costo = estado.compras_netas
        gastos = costo + estado.gastos.total_gastos if costo is not None else None
        es_cop = estado.moneda == "COP"
        detalles.append(schemas.PnLDetail(
            moneda=estado.moneda, ingresos=ventas, gastos=gastos, balance=estado.utilidad_periodo,
            ingresos_cop=ventas if es_cop else None, gastos_cop=gastos if es_cop else None,
            balance_cop=estado.utilidad_periodo if es_cop else None,
        ))
    return schemas.PnLResponse(mes=mes, detalles=detalles)


def obtener_rentabilidad_productos(db: Session) -> List[schemas.RentabilidadProductoResponse]:
    # Obtener todos los productos
    productos = db.query(Producto).filter(Producto.activo == True).all()
    if not productos:
        return []

    producto_ids = [p.id for p in productos]

    # 1. UNA sola query con las ventas de TODOS los productos (agrupada),
    #    en lugar de 1 query por producto (evita N+1).
    ventas_info = (
        db.query(
            DetalleVenta.producto_id,
            Venta.moneda_id,
            func.sum(DetalleVenta.cantidad).label("cantidad"),
            func.sum(DetalleVenta.cantidad * DetalleVenta.precio).label("ingreso_total")
        )
        .join(Venta, DetalleVenta.venta_id == Venta.id)
        .filter(DetalleVenta.producto_id.in_(producto_ids))
        .group_by(DetalleVenta.producto_id, Venta.moneda_id)
        .all()
    )
    ventas_por_producto: Dict[int, list] = {}
    for row in ventas_info:
        ventas_por_producto.setdefault(row.producto_id, []).append(row)

    # 2. UNA sola query con el costo promedio de producción por producto
    costos_info = (
        db.query(
            DetallePedido.producto_id,
            func.avg(CostoProduccion.costo_total).label("costo_promedio")
        )
        .join(OrdenProduccion, CostoProduccion.orden_produccion_id == OrdenProduccion.id)
        .join(DetallePedido, OrdenProduccion.detalle_pedido_id == DetallePedido.id)
        .filter(DetallePedido.producto_id.in_(producto_ids), OrdenProduccion.estado == "FINALIZADA")
        .group_by(DetallePedido.producto_id)
        .all()
    )
    costos_por_producto = {row.producto_id: float(row.costo_promedio or 0.0) for row in costos_info}

    # 3. Monedas cargadas una sola vez (tabla pequeña)
    monedas = {m.id: m.codigo for m in db.query(Moneda).all()}

    resultados = []
    for prod in productos:
        costo_medio = costos_por_producto.get(prod.id, 0.0)

        for v in ventas_por_producto.get(prod.id, []):
            moneda_cod = monedas.get(v.moneda_id, "USD")
            cant = float(v.cantidad or 0.0)
            ing_tot = float(v.ingreso_total or 0.0)
            px_prom = ing_tot / cant if cant > 0 else 0.0
            
            # Margen = precio venta - costo
            margen = px_prom - costo_medio

            resultados.append(
                schemas.RentabilidadProductoResponse(
                    producto_id=prod.id,
                    producto_nombre=prod.nombre,
                    cantidad_vendida=cant,
                    precio_promedio_venta=px_prom,
                    costo_promedio_produccion=costo_medio,
                    margen_promedio=margen,
                    moneda=moneda_cod
                )
            )

    return resultados


def obtener_alertas_stock(db: Session, umbral: Decimal) -> List[schemas.ReportAlertaStockResponse]:
    # Consultamos inventarios por debajo del umbral
    query = (
        db.query(Inventario)
        .filter(Inventario.cantidad <= umbral)
        .all()
    )
    
    resultados = []
    for inv in query:
        # Traemos material y ubicación manualmente para evitar fallos si joinedload tiene issues
        material = inv.material
        ubicacion = inv.ubicacion
        if material:
            # obtener abreviatura unidad
            um_abrev = "und"
            unidad = db.query(UnidadMedida).filter(UnidadMedida.id == material.unidad_medida_id).first()
            if unidad:
                um_abrev = unidad.abreviatura
                
            resultados.append(
                schemas.ReportAlertaStockResponse(
                    material_id=inv.material_id,
                    material_nombre=material.nombre,
                    cantidad_actual=float(inv.cantidad),
                    umbral=float(umbral),
                    unidad_medida=um_abrev,
                    ubicacion_nombre=ubicacion.nombre if ubicacion else "Depósito"
                )
            )
            
    return resultados


# ------------------------------------------------------------
# CRUD: Conceptos de reporte
# ------------------------------------------------------------
def listar_conceptos(db: Session, seccion: Optional[str] = None) -> List[model.ConceptoReporte]:
    query = db.query(model.ConceptoReporte).order_by(model.ConceptoReporte.orden, model.ConceptoReporte.id)
    if seccion:
        query = query.filter(model.ConceptoReporte.seccion == seccion)
    return query.all()

def crear_concepto(db: Session, esquema: schemas.ConceptoReporteCreate) -> model.ConceptoReporte:
    obj = model.ConceptoReporte(**esquema.model_dump())
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj

def actualizar_concepto(db: Session, concepto_id: int, esquema: schemas.ConceptoReporteUpdate) -> Optional[model.ConceptoReporte]:
    obj = db.query(model.ConceptoReporte).filter(model.ConceptoReporte.id == concepto_id).first()
    if not obj:
        return None
    for campo, valor in esquema.model_dump(exclude_unset=True).items():
        setattr(obj, campo, valor)
    db.commit()
    db.refresh(obj)
    return obj

def eliminar_concepto(db: Session, concepto_id: int) -> bool:
    obj = db.query(model.ConceptoReporte).filter(model.ConceptoReporte.id == concepto_id).first()
    if not obj:
        return False
    db.delete(obj)
    db.commit()
    return True


# ------------------------------------------------------------
# CRUD: Valores mensuales de conceptos (corte de inventario)
# ------------------------------------------------------------
def obtener_valores_mensuales(db: Session, mes: str) -> List[model.ValorConceptoMensual]:
    return db.query(model.ValorConceptoMensual).filter(model.ValorConceptoMensual.mes == mes).all()

def guardar_valores_mensuales(db: Session, mes: str, valores: List[schemas.ValorConceptoMensualCreate]) -> List[model.ValorConceptoMensual]:
    """Upsert: crea o actualiza el valor de cada concepto para el mes."""
    guardados = []
    for v in valores:
        existente = (
            db.query(model.ValorConceptoMensual)
            .filter(model.ValorConceptoMensual.mes == mes, model.ValorConceptoMensual.concepto_id == v.concepto_id)
            .first()
        )
        if existente:
            existente.valor_inicial = v.valor_inicial
            existente.valor_final = v.valor_final
            existente.moneda_id = v.moneda_id
            existente.observaciones = v.observaciones
            guardados.append(existente)
        else:
            obj = model.ValorConceptoMensual(mes=mes, **v.model_dump(exclude={"mes"}))
            db.add(obj)
            guardados.append(obj)
    db.commit()
    for g in guardados:
        db.refresh(g)
    return guardados


# ------------------------------------------------------------
# CRUD: Métodos de caja
# ------------------------------------------------------------
def listar_metodos_caja(db: Session) -> List[model.MetodoCaja]:
    return db.query(model.MetodoCaja).order_by(model.MetodoCaja.orden, model.MetodoCaja.id).all()

def crear_metodo_caja(db: Session, esquema: schemas.MetodoCajaCreate) -> model.MetodoCaja:
    CODIGO_MONEDA = {"EFECTIVO_USD": 2, "ZELLE": 2, "BINANCE": 2, "EFECTIVO_VES": 3, "BANCARIBE": 3}
    moneda_id = esquema.moneda_id or CODIGO_MONEDA.get(esquema.codigo, 1)
    datos = esquema.model_dump()
    datos["moneda_id"] = moneda_id
    obj = model.MetodoCaja(**datos)
    db.add(obj)
    db.flush()
    moneda = db.query(Moneda).filter(Moneda.id == moneda_id).first()
    codigo_moneda = moneda.codigo if moneda else "COP"
    monto_inicial = 1_000_000.0 if moneda_id == 1 else 0.0
    if monto_inicial > 0:
        from app.core.caja import registrar_movimiento_caja
        registrar_movimiento_caja(
            db,
            metodo_caja_id=obj.id,
            tipo="APERTURA",
            monto=monto_inicial,
            moneda_id=moneda_id,
            tasa_cambio=1.0,
            fecha=hoy_ve(),
            referencia="Saldo inicial por defecto",
            concepto=f"Apertura por defecto: {monto_inicial:,.0f} {codigo_moneda}",
        )
    db.commit()
    db.refresh(obj)
    return obj

def actualizar_metodo_caja(db: Session, metodo_id: int, esquema: schemas.MetodoCajaUpdate) -> Optional[model.MetodoCaja]:
    obj = db.query(model.MetodoCaja).filter(model.MetodoCaja.id == metodo_id).first()
    if not obj:
        return None
    for campo, valor in esquema.model_dump(exclude_unset=True).items():
        setattr(obj, campo, valor)
    db.commit()
    db.refresh(obj)
    return obj

def eliminar_metodo_caja(db: Session, metodo_id: int) -> bool:
    obj = db.query(model.MetodoCaja).filter(model.MetodoCaja.id == metodo_id).first()
    if not obj:
        return False
    en_uso = db.query(model.MovimientoCaja).filter(
        model.MovimientoCaja.metodo_caja_id == metodo_id
    ).first()
    if en_uso:
        raise ValueError(
            "El método de caja tiene movimientos asociados; "
            "desactívalo (activo=false) en lugar de eliminarlo."
        )
    db.delete(obj)
    db.commit()
    return True


# ------------------------------------------------------------
# CRUD: Movimientos de caja
# ------------------------------------------------------------
def listar_movimientos_caja(db: Session, metodo_id: Optional[int] = None, fecha_desde: Optional[date] = None, fecha_hasta: Optional[date] = None) -> List[model.MovimientoCaja]:
    query = db.query(model.MovimientoCaja)
    if metodo_id:
        query = query.filter(model.MovimientoCaja.metodo_caja_id == metodo_id)
    if fecha_desde:
        query = query.filter(model.MovimientoCaja.fecha >= fecha_desde)
    if fecha_hasta:
        query = query.filter(model.MovimientoCaja.fecha <= fecha_hasta)
    movimientos = query.order_by(model.MovimientoCaja.fecha.desc(), model.MovimientoCaja.id.desc()).all()
    return _adjuntar_clasificacion(db, movimientos)

def crear_movimiento_caja(db: Session, esquema: schemas.MovimientoCajaCreate, usuario_id: Optional[int] = None) -> model.MovimientoCaja:
    datos = esquema.model_dump()
    cobro = datos.pop("cobro_prestamo", None)
    tipo_prestamo = datos.pop("tipo_prestamo", None)

    plan_cobro = None
    tasa_conversion_cobro = Decimal("1.0")
    moneda_cuenta_cobro_id: Optional[int] = None

    if cobro is not None:
        # Cobro de un préstamo: la entrada de caja y el abono al préstamo son
        # UNA sola operación. El monto viaja en la moneda del préstamo; lo que
        # entra a la cuenta se calcula aquí (con la tasa indicada si difieren).
        if datos["tipo"] != "ENTRADA":
            raise ValueError("El cobro de un préstamo se registra como ENTRADA de caja.")
        from app.modules.prestamos import service as prestamos_service

        plan_cobro = prestamos_service.planificar_cobro(
            db,
            persona_nombre=cobro["persona_nombre"],
            moneda_id=cobro["moneda_id"],
            monto=cobro["monto"],
        )
        cuenta_destino = (
            db.query(model.MetodoCaja)
            .filter(model.MetodoCaja.id == datos["metodo_caja_id"])
            .first()
        )
        if cuenta_destino is None:
            raise ValueError("La cuenta de caja indicada no existe.")
        moneda_cuenta_cobro_id = cuenta_destino.moneda_id or 1
        if moneda_cuenta_cobro_id == cobro["moneda_id"]:
            monto_cuenta = Decimal(str(plan_cobro.monto))
        else:
            tasa_indicada = cobro.get("tasa_conversion")
            if not tasa_indicada or Decimal(str(tasa_indicada)) <= 0:
                raise ValueError(
                    "Indica la tasa de cambio: 1 [moneda del préstamo] = ? "
                    "[moneda de la cuenta]."
                )
            tasa_conversion_cobro = Decimal(str(tasa_indicada))
            monto_cuenta = (Decimal(str(plan_cobro.monto)) * tasa_conversion_cobro).quantize(
                Decimal("0.01")
            )
        monto_base = plan_cobro.monto_base
        datos["moneda_id"] = moneda_cuenta_cobro_id
        datos["monto"] = monto_cuenta
        datos["tasa_cambio"] = (
            (monto_base / monto_cuenta).quantize(Decimal("0.000001"))
            if monto_cuenta > 0
            else Decimal("1.0")
        )
        datos["monto_en_moneda_base"] = monto_base
        datos["persona_entidad"] = plan_cobro.persona_nombre
        if not datos.get("concepto"):
            datos["concepto"] = f"Cobro de préstamo · {plan_cobro.persona_nombre}"
    else:
        monto = Decimal(str(datos["monto"]))
        # La tasa no se pide en el formulario de caja: se resuelve sola. Para COP
        # es 1; para otra moneda se usa la TRM registrada a la fecha.
        tasa = datos.get("tasa_cambio")
        moneda = db.query(Moneda).filter(Moneda.id == datos["moneda_id"]).first()
        if moneda is not None and moneda.codigo == "COP":
            tasa = Decimal("1.0")
        elif tasa is None:
            from app.modules.tasas_cambio.service import obtener_tasa_moneda_a_cop
            tasa = obtener_tasa_moneda_a_cop(db, datos["moneda_id"], datos["fecha"])
        tasa = Decimal(str(tasa or 1.0))
        datos["tasa_cambio"] = tasa
        datos["monto_en_moneda_base"] = round(monto * tasa, 2)

    for campo in ("persona_entidad", "concepto", "referencia"):
        if datos.get(campo) is not None:
            datos[campo] = str(datos[campo]).strip() or None

    # Clasificación opcional SOLO para salidas: la salida queda además como
    # Gasto clasificado (G D/C/P/F/I o Préstamo), que es lo que la dueña
    # marca en su libro. En entradas no aplica.
    from app.modules.gastos import service as gastos_service

    clasificacion = datos.pop("clasificacion", None)
    if clasificacion is not None:
        clasificacion = gastos_service.normalizar_clasificacion(clasificacion)
    if clasificacion is not None and datos["tipo"] != "SALIDA":
        raise ValueError(
            "Solo las salidas de caja se pueden clasificar como gasto o préstamo."
        )

    # Préstamo que se hace: queda por cobrar a nombre de la persona. El pago de
    # un préstamo propio (PAGO_DEUDA) es solo el egreso y no genera deuda.
    if clasificacion == "PRESTAMO":
        tipo_prestamo = tipo_prestamo or "POR_COBRAR"
        if tipo_prestamo == "POR_COBRAR" and not (datos.get("persona_entidad") or "").strip():
            raise ValueError(
                "Indica la persona a la que le prestaste el dinero (para poder cobrárselo después)."
            )
    else:
        tipo_prestamo = None

    datos["usuario_id"] = usuario_id

    if clasificacion is None:
        obj = model.MovimientoCaja(**datos)
        db.add(obj)
        db.flush()
        if plan_cobro is not None:
            from app.modules.prestamos import service as prestamos_service

            prestamos_service.registrar_cobro(
                db,
                plan_cobro,
                movimiento=obj,
                moneda_cuenta_id=moneda_cuenta_cobro_id or obj.moneda_id,
                tasa_conversion=tasa_conversion_cobro,
                usuario_id=usuario_id,
            )
        db.commit()
        db.refresh(obj)
        return _adjuntar_clasificacion(db, obj)

    # Salida clasificada: se crea el Gasto (con su tipo del catálogo) y el
    # gasto genera el movimiento de caja. Así aparece en Gastos y en reportes,
    # sin duplicar el egreso.
    from app.modules.gastos import schemas as gastos_schemas

    cuenta = (
        db.query(model.MetodoCaja)
        .filter(model.MetodoCaja.id == datos["metodo_caja_id"])
        .first()
    )
    concepto = datos.get("concepto") or (
        f"Salida de caja · {cuenta.nombre}" if cuenta else "Salida de caja"
    )
    persona = datos.get("persona_entidad")
    tipo_gasto = gastos_service.tipo_gasto_para_clasificacion(db, clasificacion)
    gasto_in = gastos_schemas.GastoCreate(
        tipo_gasto_id=tipo_gasto.id,
        moneda_id=datos["moneda_id"],
        fecha=datos["fecha"],
        descripcion=concepto,
        monto=monto,
        tasa_cambio=tasa,
        clasificacion=clasificacion,
        metodo_caja_id=datos["metodo_caja_id"],
        observaciones=(f"Persona/entidad: {persona}" if persona else None),
    )
    usuario = db.get(Usuario, usuario_id) if usuario_id else None
    gasto = gastos_service.crear_gasto(db, gasto_in, usuario, commit=False)
    obj = (
        db.query(model.MovimientoCaja)
        .filter(model.MovimientoCaja.referencia == f"Gasto #{gasto.id}")
        .first()
    )
    if obj is None:
        raise ValueError("No se pudo crear el movimiento de la salida clasificada.")
    if persona:
        obj.persona_entidad = persona

    if tipo_prestamo == "POR_COBRAR":
        from app.modules.prestamos import service as prestamos_service

        prestamos_service.crear_prestamo(
            db,
            persona_nombre=obj.persona_entidad,
            fecha=obj.fecha,
            moneda_id=obj.moneda_id,
            monto=obj.monto,
            tasa_cambio=obj.tasa_cambio,
            metodo_caja_id=obj.metodo_caja_id,
            movimiento_caja_id=obj.id,
            observaciones=obj.concepto,
            usuario_id=usuario_id,
        )

    db.commit()
    db.refresh(obj)
    return _adjuntar_clasificacion(db, obj)

def _validar_borrado_transferencia(
    obj: model.MovimientoCaja, usuario: Optional[Usuario]
) -> None:
    """Una transferencia son dos patas unidas: solo Dueño/Administrador puede
    borrarla completa (nunca una sola pata)."""
    if not obj.transferencia_id:
        return
    if usuario is None:
        return  # llamadas internas ya autorizadas (p. ej. /reports es solo-admin)
    from app.modules.users.deps import es_admin_user

    if not es_admin_user(usuario):
        raise ValueError(
            "Esta fila es una pata de una transferencia entre cuentas: solo "
            "Dueño/Administrador puede eliminarla (se borran las dos patas)."
        )


def _gasto_id_de_movimiento(obj: model.MovimientoCaja) -> Optional[int]:
    """ID del Gasto espejo cuando el movimiento nació de una salida clasificada."""
    referencia = (obj.referencia or "").strip()
    if not referencia.startswith("Gasto #"):
        return None
    try:
        return int(referencia.split("#", 1)[1].split()[0])
    except (ValueError, IndexError):
        return None


def _adjuntar_clasificacion(db: Session, movimientos):
    """Expone en cada movimiento la clasificación de su Gasto espejo.

    `movimiento_caja` no guarda la clasificación (vive en el Gasto); el schema
    de respuesta la declara opcional, así que se completa aquí para que la
    pantalla de Cuentas pueda mostrarla y editarla.
    """
    lista = movimientos if isinstance(movimientos, list) else [movimientos]
    gasto_ids = {gid for m in lista for gid in [_gasto_id_de_movimiento(m)] if gid}
    mapa = {}
    if gasto_ids:
        mapa = {
            g.id: g.clasificacion
            for g in db.query(Gasto).filter(Gasto.id.in_(gasto_ids)).all()
        }
    for m in lista:
        m.clasificacion = mapa.get(_gasto_id_de_movimiento(m))
    return movimientos


def _snapshot_movimiento(obj: model.MovimientoCaja, db: Optional[Session] = None) -> dict:
    """Datos del asiento para la auditoría (antes de corregirlo o borrarlo)."""
    datos = {
        "metodo_caja_id": obj.metodo_caja_id,
        "fecha": obj.fecha,
        "hora": obj.hora,
        "tipo": obj.tipo,
        "monto": obj.monto,
        "moneda_id": obj.moneda_id,
        "persona_entidad": obj.persona_entidad,
        "concepto": obj.concepto,
        "referencia": obj.referencia,
        "pago_id": obj.pago_id,
        "transferencia_id": obj.transferencia_id,
    }
    if db is not None:
        gasto_id = _gasto_id_de_movimiento(obj)
        if gasto_id:
            gasto = db.query(Gasto).filter(Gasto.id == gasto_id).first()
            datos["clasificacion"] = gasto.clasificacion if gasto else None
    return datos


def _validar_movimiento_editable(db: Session, obj: model.MovimientoCaja) -> None:
    """Un asiento derivado no se edita por separado: su origen manda.

    - Pago de venta: el abono (monto/fecha/cuenta) se corrige desde Ventas con
      su historial de correcciones; editar solo la caja descuadraría la venta.
    - Transferencia: son dos patas unidas; cambiar una sola fabrica o
      desaparece dinero. Se elimina completa y se crea de nuevo.
    - Cobro de préstamo: el abono quedó atado a este asiento; el saldo se
      recalcula al eliminarlo. Se corrige eliminando y creando de nuevo.
    """
    gasto_id = _gasto_id_de_movimiento(obj)
    if gasto_id:
        from app.modules.inventory.entrada_pagos import proteger_gasto_entrada
        proteger_gasto_entrada(db, gasto_id)
    if obj.pago_id:
        raise ValueError(
            "Este movimiento viene de un cobro de venta: el abono se corrige "
            "desde Ventas, no desde el libro de caja."
        )
    if obj.transferencia_id:
        raise ValueError(
            "Es una pata de una transferencia entre cuentas: no se puede "
            "editar por separado. Elimina la transferencia y créala de nuevo."
        )
    from app.modules.prestamos import service as prestamos_service

    if prestamos_service.pagos_de_movimiento(db, obj.id):
        raise ValueError(
            "Este movimiento es un cobro de préstamo: elimínalo y créalo de "
            "nuevo para corregirlo (el saldo se ajusta solo)."
        )


def actualizar_movimiento_caja(
    db: Session,
    movimiento_id: int,
    esquema: schemas.MovimientoCajaUpdate,
    usuario: Optional[Usuario] = None,
) -> Optional[model.MovimientoCaja]:
    obj = db.query(model.MovimientoCaja).filter(model.MovimientoCaja.id == movimiento_id).first()
    if not obj:
        return None
    datos = esquema.model_dump(exclude_unset=True)
    # El tipo de gasto (clasificación) no vive en movimiento_caja: se aplica
    # sobre el Gasto espejo. Se saca de `datos` para que el setattr genérico
    # no intente escribirlo como columna.
    clasificacion_enviada = "clasificacion" in datos
    clasificacion = datos.pop("clasificacion", None)
    if clasificacion_enviada:
        from app.modules.gastos import service as gastos_service

        clasificacion = gastos_service.normalizar_clasificacion(clasificacion)
        if clasificacion is not None and obj.tipo != "SALIDA":
            raise ValueError(
                "Solo las salidas de caja se pueden clasificar como gasto o préstamo."
            )
        if clasificacion == "PRESTAMO":
            raise ValueError(
                "Un préstamo no se crea desde la edición del libro: elimina la "
                "salida y créala de nuevo con el tipo de gasto Préstamo."
            )
    # La hora solo ACOMODA la fila en el libro (no mueve dinero), así que se
    # puede corregir incluso en asientos derivados (cobro o transferencia).
    # Cualquier otro campo sigue bloqueado en esos casos.
    if (set(datos) - {"hora"}) or clasificacion_enviada:
        _validar_movimiento_editable(db, obj)

    # La salida que creó un préstamo y su deuda son la misma operación: los
    # datos básicos se mantienen sincronizados (mientras no haya cobros).
    from app.modules.prestamos import service as prestamos_service

    prestamo_origen = prestamos_service.prestamo_de_movimiento(db, obj.id)
    if prestamo_origen is not None:
        # Solo bloquea si REALMENTE cambian los datos que sostienen la deuda:
        # el formulario reenvía monto/fecha aunque el usuario solo corrija el
        # concepto, y eso no debe impedir la edición.
        persona_nueva = (str(datos.get("persona_entidad") or "").strip() or None)
        cambia_monto = "monto" in datos and Decimal(str(datos["monto"])) != Decimal(str(obj.monto))
        cambia_fecha = "fecha" in datos and datos["fecha"] != obj.fecha
        cambia_persona = "persona_entidad" in datos and persona_nueva != obj.persona_entidad
        if (cambia_monto or cambia_fecha or cambia_persona) and prestamos_service.pagos_de_prestamo(
            db, prestamo_origen.id
        ):
            raise ValueError(
                "Este movimiento creó un préstamo que ya tiene cobros: no se puede "
                "cambiar monto, fecha ni persona. Elimina primero las entradas de cobro."
            )

    antes = _snapshot_movimiento(obj, db)

    # Movimiento espejo de un gasto (referencia "Gasto #N"): corregir el
    # movimiento también debe corregir el gasto, o la caja y los reportes
    # quedan descuadrados. Cambiar el tipo (salida↔entrada) no tiene sentido
    # para un gasto: se rechaza y se corrige desde Gastos.
    gasto_espejo = None
    gasto_id = _gasto_id_de_movimiento(obj)
    if gasto_id:
        gasto_espejo = db.query(Gasto).filter(Gasto.id == gasto_id).first()
    if gasto_espejo is not None and "tipo" in datos and datos["tipo"] != obj.tipo:
        raise ValueError(
            "No se puede cambiar el tipo de un movimiento clasificado como gasto. "
            "Corrígelo desde Gastos o elimínalo y créalo de nuevo."
        )

    # Corrección del tipo de gasto (clasificación). Si la salida ya tiene Gasto
    # espejo se actualiza ese mismo registro; si no lo tiene, se crea el Gasto
    # SIN método de caja (no genera otro movimiento) y se vincula este asiento,
    # así el egreso no se duplica en el libro.
    if clasificacion_enviada:
        if prestamo_origen is not None:
            raise ValueError(
                "Este movimiento creó un préstamo: su tipo de gasto no se cambia "
                "desde el libro. Elimínalo y créalo de nuevo."
            )
        from app.modules.gastos import service as gastos_service
        from app.modules.gastos import schemas as gastos_schemas

        if gasto_espejo is None and clasificacion is not None:
            tipo_gasto = gastos_service.tipo_gasto_para_clasificacion(db, clasificacion)
            persona = str(datos.get("persona_entidad", obj.persona_entidad) or "").strip() or None
            concepto = str(datos.get("concepto", obj.concepto) or "").strip() or f"Salida de caja #{obj.id}"
            gasto_espejo = gastos_service.crear_gasto(
                db,
                gastos_schemas.GastoCreate(
                    tipo_gasto_id=tipo_gasto.id,
                    moneda_id=obj.moneda_id,
                    fecha=datos.get("fecha", obj.fecha),
                    descripcion=concepto,
                    monto=datos.get("monto", obj.monto),
                    tasa_cambio=obj.tasa_cambio,
                    clasificacion=clasificacion,
                    observaciones=(f"Persona/entidad: {persona}" if persona else None),
                ),
                usuario,
                commit=False,
            )
            obj.referencia = f"Gasto #{gasto_espejo.id}"
        elif gasto_espejo is not None:
            if clasificacion is None:
                # Se quita la clasificación, pero el egreso sigue existiendo
                # como gasto (sin clasificar): no se borra dinero del P&L.
                gasto_espejo.clasificacion = None
            else:
                gasto_espejo.clasificacion = clasificacion
                gasto_espejo.tipo_gasto_id = (
                    gastos_service.tipo_gasto_para_clasificacion(db, clasificacion).id
                )

    for campo, valor in datos.items():
        setattr(obj, campo, valor)
    if "monto" in datos or "tasa_cambio" in datos:
        obj.monto_en_moneda_base = round(Decimal(str(obj.monto)) * Decimal(str(obj.tasa_cambio or 1.0)), 2)

    if prestamo_origen is not None:
        if "monto" in datos:
            prestamo_origen.monto = obj.monto
            prestamo_origen.monto_en_moneda_base = obj.monto_en_moneda_base
        if "fecha" in datos:
            prestamo_origen.fecha = obj.fecha
        if "persona_entidad" in datos and obj.persona_entidad:
            prestamo_origen.persona_nombre = obj.persona_entidad

    # Una transferencia es UNA operación: la hora (que solo posiciona la fila
    # en el libro) se aplica a las dos patas para que se lean juntas.
    if "hora" in datos and obj.transferencia_id:
        db.query(model.MovimientoCaja).filter(
            model.MovimientoCaja.transferencia_id == obj.transferencia_id,
            model.MovimientoCaja.id != obj.id,
        ).update(
            {model.MovimientoCaja.hora: obj.hora},
            synchronize_session=False,
        )

    if gasto_espejo is not None:
        if "monto" in datos:
            gasto_espejo.monto = obj.monto
        if "fecha" in datos:
            gasto_espejo.fecha = obj.fecha
        if "concepto" in datos:
            gasto_espejo.descripcion = obj.concepto
        if "persona_entidad" in datos:
            gasto_espejo.observaciones = (
                f"Persona/entidad: {obj.persona_entidad}" if obj.persona_entidad else None
            )
        gasto_espejo.monto_en_moneda_base = obj.monto_en_moneda_base

    record_event(
        db,
        actor=usuario,
        action="UPDATE",
        entity_type="movimiento_caja",
        entity_id=obj.id,
        before=antes,
        after=_snapshot_movimiento(obj, db),
    )
    db.commit()
    db.refresh(obj)
    return _adjuntar_clasificacion(db, obj)

def eliminar_movimiento_caja(
    db: Session,
    movimiento_id: int,
    usuario: Optional[Usuario] = None,
) -> bool:
    obj = db.query(model.MovimientoCaja).filter(model.MovimientoCaja.id == movimiento_id).first()
    if not obj:
        return False
    if obj.pago_id:
        # Borrar solo la pata de caja dejaría el abono de la venta intacto (y
        # la venta cobrada sin dinero). No hay borrado de abonos: se corrige o
        # se elimina la venta completa desde Ventas.
        raise ValueError(
            "Este movimiento viene de un cobro de venta: no se elimina desde "
            "el libro. Corrige o elimina la venta desde Ventas."
        )
    _validar_borrado_transferencia(obj, usuario)
    antes = _snapshot_movimiento(obj, db)

    # Préstamos: si este asiento es un cobro, devuelve el saldo al préstamo;
    # si es la salida que prestó el dinero, borra el préstamo (solo cuando no
    # tiene cobros). Sin esto quedarían deudas fantasma o saldos inflados.
    from app.modules.prestamos import service as prestamos_service

    prestamos_service.revertir_cobros_de_movimiento(db, obj.id)
    prestamos_service.eliminar_prestamo_de_movimiento(db, obj.id)

    # Salida clasificada: su Gasto es la otra cara del asiento. Borrar solo el
    # movimiento dejaría el gasto (y los reportes) vivos, así que se elimina el
    # gasto completo, que a su vez retira su movimiento espejo.
    gasto_id = _gasto_id_de_movimiento(obj)
    if gasto_id:
        from app.modules.gastos import service as gastos_service

        gasto = db.query(Gasto).filter(Gasto.id == gasto_id).first()
        if gasto is not None:
            if not gastos_service.eliminar_gasto(db, gasto_id, usuario, commit=False):
                raise ValueError(
                    "Este movimiento tiene un gasto asociado registrado por "
                    "otro usuario: solo su autor o Dueño/Administrador puede "
                    "eliminarlo."
                )
            record_event(
                db,
                actor=usuario,
                action="DELETE",
                entity_type="movimiento_caja",
                entity_id=obj.id,
                before=antes,
            )
            db.commit()
            return True

    # Una transferencia es UNA operación con dos patas: borrar una borra ambas
    # (dejar una sola pata fabricaría dinero o lo haría desaparecer del libro).
    if obj.transferencia_id:
        db.query(model.MovimientoCaja).filter(
            model.MovimientoCaja.transferencia_id == obj.transferencia_id
        ).delete(synchronize_session=False)
    else:
        db.delete(obj)
    record_event(
        db,
        actor=usuario,
        action="DELETE",
        entity_type="movimiento_caja",
        entity_id=obj.id,
        before=antes,
    )
    db.commit()
    return True


# ------------------------------------------------------------
# Transferencias entre cuentas de caja
# ------------------------------------------------------------
class SaldoInsuficienteError(ValueError):
    """La cuenta origen no tiene saldo suficiente para la transferencia."""


def _saldo_cuenta_a_fecha(
    db: Session,
    metodo_caja_id: int,
    moneda_id: int,
    hasta: Optional[date] = None,
) -> Decimal:
    """Saldo disponible de una cuenta EN UNA MONEDA.

    Con `hasta` cuenta solo movimientos con fecha <= esa fecha; con `hasta=None`
    usa la posición registrada completa (lo correcto para validar una salida:
    una pata futura ya asentada no debe poder eludir el chequeo)."""
    query = db.query(model.MovimientoCaja).filter(
        model.MovimientoCaja.metodo_caja_id == metodo_caja_id,
        model.MovimientoCaja.moneda_id == moneda_id,
    )
    if hasta is not None:
        query = query.filter(model.MovimientoCaja.fecha <= hasta)
    movs = query.all()
    saldo = Decimal("0.0")
    for m in movs:
        signo = Decimal("-1") if m.tipo == "SALIDA" else Decimal("1")
        saldo += signo * Decimal(str(m.monto))
    return saldo


def _tasa_registrada_a_cop(db: Session, moneda_id: int, fecha: date) -> Optional[Decimal]:
    """Última tasa moneda → COP registrada a la fecha (o la más próxima si no
    hay exacta). None si no existe ninguna: a diferencia del cobro de ventas,
    aquí NO se asume 1.0 (1 USD = 1 COP fabricaría o destruiría dinero)."""
    tasa = db.query(TasaCambio).filter(
        TasaCambio.moneda_origen_id == moneda_id,
        TasaCambio.moneda_destino_id == 1,
        TasaCambio.fecha <= fecha,
    ).order_by(TasaCambio.fecha.desc()).first()
    if not tasa:
        tasa = db.query(TasaCambio).filter(
            TasaCambio.moneda_origen_id == moneda_id,
            TasaCambio.moneda_destino_id == 1,
        ).order_by(TasaCambio.fecha.asc()).first()
    return Decimal(str(tasa.valor)) if tasa and Decimal(str(tasa.valor)) > 0 else None


def _tasa_transferencia_salida(db: Session, moneda_salida_id: int, tasa_indicada: Optional[Decimal], fecha: date) -> Decimal:
    """Resuelve y valida la tasa de la pata de salida (moneda → COP).

    - Moneda COP: tasa 1.0 fija.
    - Sin tasa indicada: usa la TRM registrada (obligatoria: si no hay, error).
    - Con tasa indicada: rechazada si se desvía más de 50% de la registrada
      (anti TRM inventada, mismo criterio que los pagos de venta).
    """
    if moneda_salida_id in (None, 1):
        return Decimal("1.0")
    registrada = _tasa_registrada_a_cop(db, moneda_salida_id, fecha)
    if tasa_indicada is None:
        if registrada is None:
            raise ValueError(
                f"No hay tasa de cambio registrada para la moneda {moneda_salida_id}. "
                "Indica la tasa (moneda → COP) al transferir."
            )
        return registrada
    tasa = Decimal(str(tasa_indicada))
    if tasa <= 0:
        raise ValueError("La tasa de cambio debe ser mayor que cero.")
    if registrada and abs(tasa - registrada) / registrada > Decimal("0.5"):
        raise ValueError(
            f"La tasa indicada ({tasa}) difiere más de 50% de la tasa registrada "
            f"({registrada}). Usa la tasa real del día."
        )
    return tasa


def _tasa_cop_registrada(db: Session, moneda_id: int, fecha: date) -> Decimal:
    """1.0 para COP; para otra moneda exige una TRM registrada a la fecha."""
    if moneda_id in (None, 1):
        return Decimal("1.0")
    tasa = _tasa_registrada_a_cop(db, moneda_id, fecha)
    if tasa is None:
        raise ValueError(
            f"No hay tasa de cambio registrada para la moneda {moneda_id}. "
            "Regístrala o indica la tasa de la transferencia."
        )
    return tasa


def _tasa_conversion_registrada(
    db: Session, moneda_origen_id: int, moneda_destino_id: int, fecha: date
) -> Optional[Decimal]:
    """Tasa destino por origen derivada de las TRM a COP, o None si falta alguna.

    No falla: una transferencia puede indicar la tasa a mano aunque no haya
    TRM registrada para una de las dos monedas.
    """
    if moneda_origen_id == moneda_destino_id:
        return Decimal("1.0")
    try:
        tasa_origen = _tasa_cop_registrada(db, moneda_origen_id, fecha)
        tasa_destino = _tasa_cop_registrada(db, moneda_destino_id, fecha)
    except ValueError:
        return None
    return (tasa_origen / tasa_destino).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)


def _validar_tasa_conversion(
    db: Session,
    moneda_origen_id: int,
    moneda_destino_id: int,
    tasa_conversion: Decimal,
    fecha: date,
) -> None:
    """Mismo anti TRM inventada de los pagos: ±50% contra la tasa registrada.

    Si no hay TRM registrada para el par, se permite la tasa manual (es la
    única forma de operar cuando el negocio aún no cargó la TRM del día).
    """
    registrada = _tasa_conversion_registrada(db, moneda_origen_id, moneda_destino_id, fecha)
    if registrada and registrada > 0:
        if abs(tasa_conversion - registrada) / registrada > Decimal("0.5"):
            raise ValueError(
                f"La tasa de conversión indicada ({tasa_conversion}) difiere más de "
                f"50% de la registrada ({registrada}). Usa la tasa real del día."
            )


def _mov_caja_response(m: model.MovimientoCaja) -> schemas.MovimientoCajaResponse:
    return schemas.MovimientoCajaResponse(
        metodo_caja_id=m.metodo_caja_id,
        fecha=m.fecha,
        tipo=m.tipo,
        monto=m.monto,
        moneda_id=m.moneda_id,
        tasa_cambio=m.tasa_cambio,
        referencia=m.referencia,
        persona_entidad=m.persona_entidad,
        concepto=m.concepto,
        id=m.id,
        usuario_id=m.usuario_id,
        monto_en_moneda_base=m.monto_en_moneda_base,
        transferencia_id=m.transferencia_id,
        pago_id=m.pago_id,
        tasa_conversion=m.tasa_conversion,
        interes=m.interes,
        created_at=m.created_at,
        metodo_caja=schemas.MetodoCajaResponse(
            id=m.metodo_caja.id, nombre=m.metodo_caja.nombre, codigo=m.metodo_caja.codigo,
            activo=m.metodo_caja.activo, orden=m.metodo_caja.orden, moneda_id=m.metodo_caja.moneda_id,
            moneda_codigo=m.metodo_caja.moneda_codigo, moneda_simbolo=m.metodo_caja.moneda_simbolo,
        ) if m.metodo_caja else None,
        moneda=schemas.MonedaResponse(
            id=m.moneda.id, codigo=m.moneda.codigo, nombre=m.moneda.nombre, simbolo=m.moneda.simbolo,
        ) if m.moneda else None,
        usuario=schemas.ResponsableResponse(
            id=m.usuario.id, nombre_usuario=m.usuario.nombre_usuario,
            nombre=m.usuario.display_name, email=m.usuario.email,
        ) if m.usuario else None,
    )


def _transferencia_response(db: Session, salida: model.MovimientoCaja) -> schemas.TransferenciaResponse:
    destino_id = salida.transferencia_id
    entrada = (
        db.query(model.MovimientoCaja)
        .filter(model.MovimientoCaja.transferencia_id == destino_id, model.MovimientoCaja.id != salida.id)
        .first()
    )
    if entrada is None:
        raise ValueError("La transferencia está incompleta (falta la pata de entrada).")
    interes = Decimal(str(salida.interes or 0))
    if salida.tasa_conversion is not None:
        tasa_conversion = Decimal(str(salida.tasa_conversion))
        monto_convertido = (Decimal(str(salida.monto)) * tasa_conversion).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
    else:
        # Transferencias anteriores a la tasa editable: lo convertido es lo
        # que entró, descontando el interés si lo hubiera.
        monto_convertido = Decimal(str(entrada.monto)) - interes
        tasa_conversion = (
            (monto_convertido / Decimal(str(salida.monto))).quantize(
                Decimal("0.000001"), rounding=ROUND_HALF_UP
            )
            if salida.monto
            else Decimal("1.0")
        )
    return schemas.TransferenciaResponse(
        transferencia_id=destino_id,
        fecha=salida.fecha,
        monto_salida=salida.monto,
        monto_convertido=monto_convertido,
        monto_entrada=entrada.monto,
        moneda_salida_codigo=salida.moneda.codigo if salida.moneda else "?",
        moneda_entrada_codigo=entrada.moneda.codigo if entrada.moneda else "?",
        tasa_cambio=salida.tasa_cambio,
        tasa_conversion=tasa_conversion,
        interes=abs(interes),
        interes_signo="SUMA" if interes >= 0 else "RESTA",
        persona_entidad=salida.persona_entidad,
        saldo_disponible_origen=_saldo_cuenta_a_fecha(
            db, salida.metodo_caja_id, salida.moneda_id, salida.fecha
        ),
        referencia=salida.referencia,
        concepto=salida.concepto,
        pata_salida=_mov_caja_response(salida),
        pata_entrada=_mov_caja_response(entrada),
    )


def tasa_transferencia(
    db: Session,
    cuenta_origen_id: int,
    cuenta_destino_id: int,
    fecha: Optional[date] = None,
) -> schemas.TasaTransferenciaResponse:
    """Tasa sugerida (destino por origen) para una transferencia entre cuentas.

    Sirve para prellenar y previsualizar el formulario. Si falta la TRM de
    alguna moneda devuelve 400: la tasa se puede digitar a mano al transferir.
    """
    fecha = fecha or hoy_ve()
    if cuenta_origen_id == cuenta_destino_id:
        raise ValueError("La cuenta de origen y la de destino deben ser distintas.")
    cuentas = (
        db.query(model.MetodoCaja)
        .filter(model.MetodoCaja.id.in_([cuenta_origen_id, cuenta_destino_id]))
        .all()
    )
    por_id = {c.id: c for c in cuentas}
    origen = por_id.get(cuenta_origen_id)
    destino = por_id.get(cuenta_destino_id)
    if not origen:
        raise ValueError("La cuenta de origen no existe.")
    if not destino:
        raise ValueError("La cuenta de destino no existe.")
    if not origen.activo or not destino.activo:
        raise ValueError("Ambas cuentas deben estar activas.")

    moneda_origen = origen.moneda_id or 1
    moneda_destino = destino.moneda_id or moneda_origen
    tasa_origen = _tasa_cop_registrada(db, moneda_origen, fecha)
    tasa_destino = _tasa_cop_registrada(db, moneda_destino, fecha)
    tasa_conversion = (
        Decimal("1.0")
        if moneda_origen == moneda_destino
        else (tasa_origen / tasa_destino).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)
    )
    return schemas.TasaTransferenciaResponse(
        cuenta_origen_id=origen.id,
        cuenta_destino_id=destino.id,
        moneda_origen_id=moneda_origen,
        moneda_destino_id=moneda_destino,
        monedas_distintas=moneda_origen != moneda_destino,
        tasa_conversion=tasa_conversion,
        tasa_origen_cop=tasa_origen,
        tasa_destino_cop=tasa_destino,
    )


def crear_transferencia(
    db: Session,
    esquema: schemas.TransferenciaCreate,
    usuario_id: Optional[int] = None,
) -> schemas.TransferenciaResponse:
    """Mueve dinero entre dos cuentas de caja como UNA operación contable de
    dos patas: SALIDA en origen + ENTRADA en destino, emparejadas por
    `transferencia_id`.

    - Valida cuentas distintas, activas y saldo disponible en origen.
    - La tasa de conversión es editable: unidades de moneda DESTINO por 1
      unidad de moneda ORIGEN. Si se omite, se deriva de las TRM registradas.
    - `interes` (en moneda destino) se suma o se resta al monto convertido
      antes de acreditar la cuenta destino.
    """
    fecha = esquema.fecha or hoy_ve()
    monto = Decimal(str(esquema.monto))
    if monto <= 0:
        raise ValueError("El monto debe ser mayor que cero.")

    if esquema.cuenta_origen_id == esquema.cuenta_destino_id:
        raise ValueError("La cuenta de origen y la de destino deben ser distintas.")
    # Bloquea ambas cuentas en orden determinista ANTES de leer el saldo: sin
    # este lock, dos transferencias simultáneas leían el mismo saldo y ambas
    # pasaban el chequeo, sobregirando la cuenta origen.
    cuentas = (
        db.query(model.MetodoCaja)
        .filter(model.MetodoCaja.id.in_([esquema.cuenta_origen_id, esquema.cuenta_destino_id]))
        .order_by(model.MetodoCaja.id)
        .with_for_update()
        .all()
    )
    por_id = {c.id: c for c in cuentas}
    origen = por_id.get(esquema.cuenta_origen_id)
    destino = por_id.get(esquema.cuenta_destino_id)
    if not origen:
        raise ValueError("La cuenta de origen no existe.")
    if not destino:
        raise ValueError("La cuenta de destino no existe.")
    if not origen.activo or not destino.activo:
        raise ValueError("Ambas cuentas deben estar activas.")

    moneda_salida = esquema.moneda_id or origen.moneda_id or 1
    moneda_entrada = destino.moneda_id or moneda_salida

    # Tasa de la pata de salida (moneda que sale → COP). Si el destino es COP
    # y el usuario dio la tasa de conversión, esa MISMA tasa es la TRM de la
    # moneda origen (1 USD = 4.000 COP); manda sobre `tasa_cambio` para que la
    # pata de entrada y la base cuadren.
    tasa_cambio_indicada = esquema.tasa_cambio
    if (
        esquema.tasa_conversion is not None
        and moneda_salida != 1
        and moneda_entrada == 1
    ):
        tasa_cambio_indicada = esquema.tasa_conversion
    tasa_salida = _tasa_transferencia_salida(db, moneda_salida, tasa_cambio_indicada, fecha)
    base_salida = (monto * tasa_salida).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    interes = Decimal(str(esquema.interes or 0))
    if interes < 0:
        raise ValueError("El interés no puede ser negativo; usa el signo (SUMA/RESTA).")
    interes_firmado = interes if esquema.interes_signo == "SUMA" else -interes

    # Pata de entrada: misma moneda (1:1) o convertida con la tasa editable.
    if moneda_entrada == moneda_salida:
        if esquema.tasa_conversion is not None:
            tasa_indicada = Decimal(str(esquema.tasa_conversion)).quantize(
                Decimal("0.000001"), rounding=ROUND_HALF_UP
            )
            if tasa_indicada != Decimal("1"):
                raise ValueError("Para cuentas en la misma moneda la tasa de conversión debe ser 1.")
        tasa_conversion = Decimal("1.0")
        monto_convertido = monto.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        tasa_entrada = tasa_salida
    else:
        if esquema.tasa_conversion is not None:
            tasa_conversion = Decimal(str(esquema.tasa_conversion)).quantize(
                Decimal("0.000001"), rounding=ROUND_HALF_UP
            )
            if tasa_conversion <= 0:
                raise ValueError("La tasa de conversión debe ser mayor que cero.")
            _validar_tasa_conversion(
                db, moneda_salida, moneda_entrada, tasa_conversion, fecha
            )
        else:
            registrada = _tasa_conversion_registrada(
                db, moneda_salida, moneda_entrada, fecha
            )
            if registrada is None:
                raise ValueError(
                    "No hay tasa de cambio registrada para convertir entre estas "
                    "monedas. Indica la tasa de la transferencia."
                )
            tasa_conversion = registrada

        redondeo = Decimal("0.01")
        monto_convertido = (monto * tasa_conversion).quantize(
            redondeo, rounding=ROUND_HALF_UP
        )
        if monto_convertido <= 0:
            raise ValueError("El monto convertido a la moneda de destino queda en 0. Revisa la tasa.")

        # Tasa implícita de la pata de entrada (destino → COP), derivada de la
        # operación real para que la suma en moneda base cuadre.
        if moneda_entrada == 1:
            tasa_entrada = Decimal("1.0")
        else:
            tasa_entrada = (base_salida / monto_convertido).quantize(
                Decimal("0.000001"), rounding=ROUND_HALF_UP
            )
            if tasa_entrada <= 0:
                raise ValueError("La tasa de la cuenta destino queda en 0. Revisa la tasa.")

    redondeo_entrada = Decimal("0.01")
    monto_entrada = (monto_convertido + interes_firmado).quantize(
        redondeo_entrada, rounding=ROUND_HALF_UP
    )
    if monto_entrada <= 0:
        raise ValueError(
            "El interés deja en cero o negativo el monto que entra a la cuenta destino."
        )

    # Saldo disponible en origen contra la posición registrada completa:
    # la fecha elegida para el asiento no puede habilitar el chequeo.
    saldo_disponible = _saldo_cuenta_a_fecha(db, origen.id, moneda_salida, None)
    if monto > saldo_disponible + Decimal("0.005"):
        raise SaldoInsuficienteError(
            f"Saldo insuficiente en '{origen.nombre}': disponible {saldo_disponible:,.2f}, "
            f"solicitado {monto:,.2f}."
        )

    # Pata 1: SALIDA en origen. Su id hace de transferencia_id de la operación.
    salida = model.MovimientoCaja(
        metodo_caja_id=origen.id,
        usuario_id=usuario_id,
        fecha=fecha,
        tipo="SALIDA",
        monto=monto,
        moneda_id=moneda_salida,
        tasa_cambio=tasa_salida,
        monto_en_moneda_base=base_salida,
        tasa_conversion=tasa_conversion,
        interes=interes_firmado,
        persona_entidad=esquema.persona_entidad,
        referencia=(esquema.referencia or f"Transferencia a {destino.nombre}")[:150],
        concepto=esquema.concepto,
    )
    db.add(salida)
    db.flush()

    salida.transferencia_id = salida.id
    salida.referencia = f"Transferencia #T{salida.id} a {destino.nombre}"[:150]

    # Pata 2: ENTRADA en destino (misma transacción).
    entrada = model.MovimientoCaja(
        metodo_caja_id=destino.id,
        usuario_id=usuario_id,
        transferencia_id=salida.id,
        fecha=fecha,
        tipo="ENTRADA",
        monto=monto_entrada,
        moneda_id=moneda_entrada,
        tasa_cambio=tasa_entrada,
        monto_en_moneda_base=(monto_entrada * tasa_entrada).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        ),
        tasa_conversion=tasa_conversion,
        interes=interes_firmado,
        persona_entidad=esquema.persona_entidad,
        referencia=f"Transferencia #T{salida.id} de {origen.nombre}"[:150],
        concepto=esquema.concepto,
    )
    db.add(entrada)
    db.flush()

    record_event(
        db,
        actor=db.query(Usuario).filter(Usuario.id == usuario_id).first() if usuario_id else None,
        action="CREATE",
        entity_type="transferencia_caja",
        entity_id=salida.id,
        after={
            "cuenta_origen_id": origen.id,
            "cuenta_destino_id": destino.id,
            "monto": float(monto),
            "moneda_salida_id": moneda_salida,
            "tasa_conversion": float(tasa_conversion),
            "monto_convertido": float(monto_convertido),
            "interes": float(interes_firmado),
            "interes_signo": esquema.interes_signo,
            "persona_entidad": esquema.persona_entidad,
            "monto_entrada": float(monto_entrada),
            "moneda_entrada_id": moneda_entrada,
        },
    )
    db.commit()
    db.refresh(salida)
    db.refresh(entrada)
    return _transferencia_response(db, salida)


def listar_transferencias(
    db: Session,
    fecha_desde: Optional[date] = None,
    fecha_hasta: Optional[date] = None,
) -> List[schemas.TransferenciaResponse]:
    """Transferencias (patas emparejadas) en un rango de fechas, más recientes primero."""
    query = (
        db.query(model.MovimientoCaja)
        .options(
            sa_orm.joinedload(model.MovimientoCaja.metodo_caja),
            sa_orm.joinedload(model.MovimientoCaja.moneda),
            sa_orm.joinedload(model.MovimientoCaja.usuario),
        )
        .filter(model.MovimientoCaja.transferencia_id.isnot(None))
    )
    if fecha_desde:
        query = query.filter(model.MovimientoCaja.fecha >= fecha_desde)
    if fecha_hasta:
        query = query.filter(model.MovimientoCaja.fecha <= fecha_hasta)
    patas = query.order_by(model.MovimientoCaja.fecha.desc(), model.MovimientoCaja.id.desc()).all()

    respuestas: List[schemas.TransferenciaResponse] = []
    vistos: set = set()
    for pata in patas:
        tid = pata.transferencia_id
        if tid in vistos:
            continue
        vistos.add(tid)
        salida = pata if pata.tipo == "SALIDA" else next(
            (p for p in patas if p.transferencia_id == tid and p.tipo == "SALIDA"), None
        )
        if salida is None:
            continue
        respuestas.append(_transferencia_response(db, salida))
    return respuestas


def _concepto_movimiento(db: Session, m: "model.MovimientoCaja"):
    """Devuelve (concepto legible, responsable) de un movimiento de caja.

    Interpreta la `referencia` estándar ("Gasto #N", "Pago #N", "Nómina #N",
    "Compra #N") para enriquecerlo con el nombre real; queda NULL quien no
    aplica o si el registro original ya no existe.
    """
    quien = m.usuario.display_name if m.usuario else None
    ref = (m.referencia or "").strip()
    if ref.startswith("Gasto #"):
        try:
            g = db.query(Gasto).filter(Gasto.id == int(ref.split("#")[1].split(" ")[0])).first()
        except ValueError:
            g = None
        if g:
            nombre_tipo = g.tipo_gasto.nombre if g.tipo_gasto else "Gasto"
            desc = g.descripcion or ""
            concepto = f"Gasto: {nombre_tipo}" + (f" — {desc}" if desc else "")
            return concepto, (g.creador.display_name if g.creador else quien)
        return "Gasto", quien
    if ref.startswith("Pago #"):
        try:
            pago_id = int(ref.split("#")[1].split(" ")[0])
            f = db.query(Pago).filter(Pago.id == pago_id).first()
        except ValueError:
            f = None
        if f and f.venta:
            cliente = f.venta.cliente.nombre if f.venta.cliente else "?"
            concepto = f"Pago venta #{f.venta_id} — {cliente}"
        else:
            concepto = "Pago"
        return concepto, quien
    if ref.startswith("Nómina #"):
        return "Nómina semanal", quien
    if ref.startswith("Compra #"):
        return "Compra", quien
    if ref.startswith("Transferencia #"):
        return "Transferencia entre cuentas", quien
    if ref.startswith("CxP #"):
        # "CxP #102 abono #65" → concepto corto (la referencia va aparte y
        # la UI la muestra como chip; antes se duplicaba el texto).
        try:
            partes = ref.split("#")
            cxp_id = int(partes[1].split(" ")[0])
            abono_id = int(partes[2].split(" ")[0]) if len(partes) > 2 else None
        except (IndexError, ValueError):
            return "Abono deuda", quien
        pago = (
            db.query(PagoCuentaPorPagar)
            .options(
                sa_orm.joinedload(PagoCuentaPorPagar.creador),
                sa_orm.joinedload(PagoCuentaPorPagar.cuenta_por_pagar).joinedload(
                    CuentaPorPagar.proveedor
                ),
            )
            .filter(PagoCuentaPorPagar.id == abono_id)
            .first()
            if abono_id is not None
            else None
        )
        cxp = pago.cuenta_por_pagar if pago and pago.cuenta_por_pagar else None
        if cxp is None:
            cxp = (
                db.query(CuentaPorPagar)
                .options(sa_orm.joinedload(CuentaPorPagar.proveedor))
                .filter(CuentaPorPagar.id == cxp_id)
                .first()
            )
        proveedor = cxp.proveedor.nombre if cxp and cxp.proveedor else None
        concepto = f"Abono deuda #{cxp_id}" + (f" — {proveedor}" if proveedor else "")
        quien_pago = (
            pago.creador.display_name
            if pago and pago.creador
            else quien
        )
        return concepto, quien_pago
    return ref or "Movimiento", quien


def resumen_diario(
    db: Session, dia: date, moneda_vista: str = "COP"
) -> schemas.ResumenDiarioResponse:
    """Estado del día: saldo inicial, ingresos, egresos y quién los hizo.

    Se construye desde `movimiento_caja` (la bitácora única de caja). La
    convención es la misma que en el Libro de caja: SALIDA resta; el resto
    suma (AJUSTE lleva su signo en el monto).

    `moneda_vista` (p. ej. "USD") NO convierte nada: filtra la vista a esa
    moneda y totaliza en su valor nativo. Cada moneda se muestra según su
    moneda, sin tasa de cambio. `por_moneda` trae el resumen multimoneda y
    `monedas` las vistas disponibles (tabs); los totales `*_cop` quedan como
    referencia compatible.
    """
    codigo_vista = (moneda_vista or "COP").upper()
    mon_vista = (
        db.query(Moneda).filter(func.upper(Moneda.codigo) == codigo_vista).first()
    )
    if mon_vista is None:
        raise ValueError(f"Moneda desconocida: {moneda_vista}")
    vista_id = mon_vista.id

    def es_vista(moneda_id) -> bool:
        return (moneda_id or 1) == vista_id
    movs = (
        db.query(model.MovimientoCaja)
        .options(
            sa_orm.joinedload(model.MovimientoCaja.metodo_caja),
            sa_orm.joinedload(model.MovimientoCaja.moneda),
            sa_orm.joinedload(model.MovimientoCaja.usuario),
        )
        .filter(model.MovimientoCaja.fecha <= dia)
        .order_by(model.MovimientoCaja.fecha, model.MovimientoCaja.id)
        .all()
    )

    def cop(m) -> Decimal:
        if m.monto_en_moneda_base is not None:
            return Decimal(str(m.monto_en_moneda_base))
        return Decimal(str(m.monto)) * Decimal(str(m.tasa_cambio or 1.0))

    def signo(m) -> Decimal:
        return Decimal("-1") if m.tipo == "SALIDA" else Decimal("1")

    # Saldo por cuenta Y moneda, en la moneda nativa de cada movimiento.
    # Antes se sumaba todo convertido a COP por cuenta, mezclando USD con
    # COP en la misma cifra. El COP queda solo como referencia.
    nativo: Dict[tuple, dict] = {}

    def _linea_nativa(m) -> dict:
        key = (m.metodo_caja_id, m.moneda_id)
        lin = nativo.get(key)
        if lin is None:
            lin = nativo[key] = {
                "metodo_caja_id": m.metodo_caja_id,
                "cuenta_nombre": (
                    m.metodo_caja.nombre if m.metodo_caja else f"Cuenta #{m.metodo_caja_id}"
                ),
                "moneda_id": m.moneda_id,
                "codigo": m.moneda.codigo if m.moneda else "?",
                "simbolo": m.moneda.simbolo if m.moneda else "?",
                "inicial": Decimal("0"),
                "final": Decimal("0"),
                "inicial_cop": Decimal("0"),
                "final_cop": Decimal("0"),
            }
        return lin

    # Saldo inicial (antes del día). AJUSTE lleva su signo en el monto.
    inicial_por_cuenta: Dict[int, Decimal] = {}
    inicial_vista = Decimal("0")
    for m in movs:
        if m.fecha < dia:
            delta_cop = signo(m) * cop(m)
            inicial_por_cuenta[m.metodo_caja_id] = (
                inicial_por_cuenta.get(m.metodo_caja_id, Decimal("0")) + delta_cop
            )
            lin = _linea_nativa(m)
            delta_nat = signo(m) * Decimal(str(m.monto))
            lin["inicial"] += delta_nat
            lin["final"] += delta_nat
            lin["inicial_cop"] += delta_cop
            lin["final_cop"] += delta_cop
            if es_vista(m.moneda_id):
                inicial_vista += delta_nat
    # Las cuentas con movimiento solo el día actual también aparecen.
    for m in movs:
        if m.fecha == dia:
            _linea_nativa(m)

    # Movimientos del día + totales COP + desglose por moneda.
    # Los totales *_vista y las líneas/saldos solo cubren la moneda vista.
    movimientos: List[schemas.MovimientoDiarioResponse] = []
    total_ingresos_cop = Decimal("0.0")
    total_egresos_cop = Decimal("0.0")
    ingresos_vista = Decimal("0")
    egresos_vista = Decimal("0")
    por_moneda: Dict[int, dict] = {}
    final_por_cuenta: Dict[int, Decimal] = dict(inicial_por_cuenta)

    for m in movs:
        if m.fecha != dia:
            continue
        montocop = cop(m)
        val_cuenta = final_por_cuenta.get(m.metodo_caja_id, Decimal("0"))
        final_por_cuenta[m.metodo_caja_id] = val_cuenta + signo(m) * montocop
        lin = _linea_nativa(m)
        lin["final"] += signo(m) * Decimal(str(m.monto))
        lin["final_cop"] += signo(m) * montocop
        # Las patas de una transferencia NO son ingreso ni egreso del negocio:
        # solo redistribuyen saldo entre cuentas. Se listan, pero no suman a
        # los totales del día (igual que los "Gasto #", que vienen de la tabla).
        es_transferencia = m.transferencia_id is not None
        if m.tipo == "SALIDA":
            # Los egresos con cuenta se listan desde la TABLA GASTO (más abajo)
            # para no duplicarlos: su movimiento de caja sale por referencia.
            es_salida_de_gasto = bool((m.referencia or "").startswith("Gasto #"))
            if not es_salida_de_gasto:
                if not es_transferencia:
                    total_egresos_cop += montocop
                    if es_vista(m.moneda_id):
                        egresos_vista += Decimal(str(m.monto))
                    meta = por_moneda.setdefault(
                        m.moneda_id,
                        {"moneda_id": m.moneda_id,
                         "codigo": m.moneda.codigo if m.moneda else "?",
                         "simbolo": m.moneda.simbolo if m.moneda else "?",
                         "monto_ingresos": Decimal("0.0"), "monto_egresos": Decimal("0.0"),
                         "monto_cop": Decimal("0.0")},
                    )
                    meta["monto_egresos"] += Decimal(str(m.monto))
                    meta["monto_cop"] += montocop
                concepto, quien = _concepto_movimiento(db, m)
                movimientos.append(
                    schemas.MovimientoDiarioResponse(
                        id=m.id,
                        tipo=m.tipo,
                        moneda_codigo=m.moneda.codigo if m.moneda else "?",
                        moneda_simbolo=m.moneda.simbolo if m.moneda else "?",
                        monto=m.monto,
                        monto_cop=montocop,
                        cuenta_nombre=m.metodo_caja.nombre if m.metodo_caja else None,
                        referencia=m.referencia,
                        concepto=concepto,
                        quien=quien,
                    )
                )
        else:
            if not es_transferencia:
                total_ingresos_cop += montocop
                if es_vista(m.moneda_id):
                    ingresos_vista += Decimal(str(m.monto))
                meta = por_moneda.setdefault(
                    m.moneda_id,
                    {"moneda_id": m.moneda_id,
                     "codigo": m.moneda.codigo if m.moneda else "?",
                     "simbolo": m.moneda.simbolo if m.moneda else "?",
                     "monto_ingresos": Decimal("0.0"), "monto_egresos": Decimal("0.0"),
                     "monto_cop": Decimal("0.0")},
                )
                meta["monto_ingresos"] += Decimal(str(m.monto))
                meta["monto_cop"] += montocop

            concepto, quien = _concepto_movimiento(db, m)
            movimientos.append(
                schemas.MovimientoDiarioResponse(
                    id=m.id,
                    tipo=m.tipo,
                    moneda_codigo=m.moneda.codigo if m.moneda else "?",
                    moneda_simbolo=m.moneda.simbolo if m.moneda else "?",
                    monto=m.monto,
                    monto_cop=montocop,
                    cuenta_nombre=m.metodo_caja.nombre if m.metodo_caja else None,
                    referencia=m.referencia,
                    concepto=concepto,
                    quien=quien,
                )
            )

    # ── Egresos del día desde la TABLA GASTO ─────────────────────────────
    # Incluye los gastos SIN cuenta de caja (p.ej. consumo de materia prima en
    # producción), que nunca generaban movimiento y quedaban invisibles.
    gastos_dia = (
        db.query(Gasto)
        .options(
            sa_orm.joinedload(Gasto.tipo_gasto),
            sa_orm.joinedload(Gasto.moneda),
            sa_orm.joinedload(Gasto.area),
            sa_orm.joinedload(Gasto.creador),
        )
        .filter(Gasto.fecha == dia)
        .order_by(Gasto.id)
        .all()
    )
    if gastos_dia:
        # Gastos que nacieron de una deuda (fiado): nunca tocaron caja, por
        # eso su cuenta queda vacía. Se marcan para no confundirlos.
        ids_fiado = {
            r[0]
            for r in db.query(CuentaPorPagar.gasto_id).filter(
                CuentaPorPagar.gasto_id.in_([g.id for g in gastos_dia])
            ).all()
            if r[0] is not None
        }
        refs = {f"Gasto #{g.id}": g for g in gastos_dia}
        movs_gasto = (
            db.query(model.MovimientoCaja)
            .options(sa_orm.joinedload(model.MovimientoCaja.metodo_caja))
            .filter(model.MovimientoCaja.referencia.in_(refs.keys()))
            .all()
        )
        cuenta_por_ref = {
            mv.referencia: (mv.metodo_caja.nombre if mv.metodo_caja else None)
            for mv in movs_gasto
        }
        for g in gastos_dia:
            montocop = (
                Decimal(str(g.monto_en_moneda_base))
                if g.monto_en_moneda_base is not None
                else Decimal(str(g.monto)) * Decimal(str(g.tasa_cambio or 1.0))
            )
            total_egresos_cop += montocop
            if es_vista(g.moneda_id):
                egresos_vista += Decimal(str(g.monto))
            meta = por_moneda.setdefault(
                g.moneda_id,
                {"moneda_id": g.moneda_id,
                 "codigo": g.moneda.codigo if g.moneda else "?",
                 "simbolo": g.moneda.simbolo if g.moneda else "?",
                 "monto_ingresos": Decimal("0.0"), "monto_egresos": Decimal("0.0"),
                 "monto_cop": Decimal("0.0")},
            )
            meta["monto_egresos"] += Decimal(str(g.monto))
            meta["monto_cop"] += montocop

            concepto = g.tipo_gasto.nombre if g.tipo_gasto else "Egreso"
            if g.id in ids_fiado:
                concepto += " (fiado)"
            if g.area and g.area.nombre:
                concepto += f" · {g.area.nombre}"
            desc = (g.descripcion or "").strip()
            if desc:
                if concepto.upper().startswith("NÓMINA"):
                    partes = desc.split("—")
                    if len(partes) > 1:
                        nombre_empleado = partes[-1].strip()
                        concepto += f" — {nombre_empleado}"
                else:
                    concepto += f" — {desc}"
            movimientos.append(
                schemas.MovimientoDiarioResponse(
                    id=g.id,
                    tipo="EGRESO",
                    moneda_codigo=g.moneda.codigo if g.moneda else "?",
                    moneda_simbolo=g.moneda.simbolo if g.moneda else "?",
                    monto=g.monto,
                    monto_cop=montocop,
                    cuenta_nombre=cuenta_por_ref.get(f"Gasto #{g.id}"),
                    referencia=f"Gasto #{g.id}",
                    concepto=concepto,
                    quien=(g.creador.display_name if g.creador else "Sistema"),
                )
            )

    saldo_inicial_cop = sum(inicial_por_cuenta.values(), Decimal("0"))
    saldo_final_cop = sum(final_por_cuenta.values(), Decimal("0"))

    # La vista solo muestra su moneda: líneas y saldos de otras monedas
    # quedan fuera (el resumen multimoneda vive en `por_moneda`).
    movimientos = [mv for mv in movimientos if mv.moneda_codigo == codigo_vista]
    saldo_final_vista = sum(
        (lin["final"] for lin in nativo.values() if es_vista(lin["moneda_id"])),
        Decimal("0"),
    )

    # Una fila por (cuenta, moneda) de la vista, en valor nativo + COP ref.
    saldos_por_cuenta = [
        schemas.SaldoCuentaDiaria(
            metodo_caja_id=lin["metodo_caja_id"],
            cuenta_nombre=lin["cuenta_nombre"],
            moneda_codigo=lin["codigo"],
            moneda_simbolo=lin["simbolo"],
            saldo_inicial=lin["inicial"],
            saldo_final=lin["final"],
            saldo_inicial_cop=lin["inicial_cop"],
            saldo_final_cop=lin["final_cop"],
        )
        for lin in sorted(nativo.values(), key=lambda l: (l["cuenta_nombre"], l["codigo"]))
        if es_vista(lin["moneda_id"])
    ]

    por_moneda_resp = [
        schemas.LineaMonedaDiaria(
            moneda_id=data["moneda_id"],
            codigo=data["codigo"],
            simbolo=data["simbolo"],
            monto_ingresos=data["monto_ingresos"],
            monto_egresos=data["monto_egresos"],
            monto_cop=data["monto_cop"],
        )
        for data in por_moneda.values()
    ]

    # Monedas con movimiento en el día (tabs de la UI). COP siempre va.
    vistas: Dict[int, dict] = {1: {"codigo": "COP", "simbolo": "$"}}
    for data in por_moneda.values():
        if data["moneda_id"] and data["codigo"] != "?":
            vistas.setdefault(
                data["moneda_id"],
                {"codigo": data["codigo"], "simbolo": data["simbolo"]},
            )
    for lin in nativo.values():
        if lin["moneda_id"] and lin["codigo"] != "?":
            vistas.setdefault(
                lin["moneda_id"],
                {"codigo": lin["codigo"], "simbolo": lin["simbolo"]},
            )
    monedas = [
        schemas.MonedaVistaDiaria(
            moneda_id=mid_v,
            codigo=info["codigo"],
            simbolo=info["simbolo"],
        )
        for mid_v, info in vistas.items()
    ]
    monedas.sort(key=lambda m: (m.codigo != "COP", m.codigo))

    return schemas.ResumenDiarioResponse(
        fecha=dia,
        saldo_inicial_cop=saldo_inicial_cop,
        total_ingresos_cop=total_ingresos_cop,
        total_egresos_cop=total_egresos_cop,
        saldo_final_cop=saldo_final_cop,
        moneda_vista=codigo_vista,
        moneda_vista_simbolo=mon_vista.simbolo if mon_vista.simbolo else "?",
        saldo_inicial_vista=inicial_vista,
        total_ingresos_vista=ingresos_vista,
        total_egresos_vista=egresos_vista,
        saldo_final_vista=saldo_final_vista,
        monedas=monedas,
        movimientos=movimientos,
        por_moneda=por_moneda_resp,
        saldos_por_cuenta=saldos_por_cuenta,
    )


def resumen_cuentas(db: Session) -> List[dict]:
    """
    Saldo por cada cuenta activa: desglosado por moneda (en su propia moneda
    y en COP) y total en COP. Usa la misma convención que el Libro de caja:
    SALIDA resta; APERTURA/ENTRADA/AJUSTE suman (AJUSTE puede ser negativo).
    """
    from sqlalchemy import orm as sa_orm

    metodos = (
        db.query(model.MetodoCaja)
        .options(sa_orm.joinedload(model.MetodoCaja.moneda))
        .order_by(model.MetodoCaja.orden, model.MetodoCaja.id)
        .all()
    )
    movs = (
        db.query(model.MovimientoCaja)
        .options(sa_orm.joinedload(model.MovimientoCaja.moneda))
        .order_by(model.MovimientoCaja.metodo_caja_id, model.MovimientoCaja.id)
        .all()
    )
    monedas: dict = {}  # moneda_id -> {codigo, simbolo}
    for m in movs:
        if m.moneda and m.moneda_id not in monedas:
            monedas[m.moneda_id] = {"codigo": m.moneda.codigo, "simbolo": m.moneda.simbolo}

    resumen: List[schemas.ResumenCuentaResponse] = []
    for mc in metodos:
        mc_resp = schemas.MetodoCajaResponse(
            id=mc.id, nombre=mc.nombre, codigo=mc.codigo, activo=mc.activo,
            orden=mc.orden, moneda_id=mc.moneda_id,
            moneda_codigo=mc.moneda.codigo if mc.moneda else None,
            moneda_simbolo=mc.moneda.simbolo if mc.moneda else None,
        )
        lineas: List[schemas.LineaSaldoMoneda] = []
        for m in movs:
            if m.metodo_caja_id != mc.id:
                continue
            signo = Decimal("-1") if m.tipo == "SALIDA" else Decimal("1")
            linea = next((l for l in lineas if l.moneda_id == m.moneda_id), None)
            if linea is None:
                meta = monedas.get(m.moneda_id, {"codigo": "?", "simbolo": "?"})
                linea = schemas.LineaSaldoMoneda(
                    moneda_id=m.moneda_id, codigo=meta["codigo"], simbolo=meta["simbolo"],
                    monto=Decimal("0.0"),
                )
                lineas.append(linea)
            linea.monto += signo * Decimal(str(m.monto))
        resumen.append(schemas.ResumenCuentaResponse(metodo_caja=mc_resp, saldo_por_moneda=lineas))
    return resumen


# ------------------------------------------------------------
# CRUD: Devoluciones de venta
# ------------------------------------------------------------
def listar_devoluciones(db: Session, fecha_desde: Optional[date] = None, fecha_hasta: Optional[date] = None) -> List[model.DevolucionVenta]:
    query = db.query(model.DevolucionVenta)
    if fecha_desde:
        query = query.filter(model.DevolucionVenta.fecha >= fecha_desde)
    if fecha_hasta:
        query = query.filter(model.DevolucionVenta.fecha <= fecha_hasta)
    return query.order_by(model.DevolucionVenta.fecha.desc()).all()

def crear_devolucion(db: Session, esquema: schemas.DevolucionVentaCreate) -> model.DevolucionVenta:
    # 1. La devolución debe corresponder a una venta existente y no superar lo cobrado.
    from app.modules.sales.model import Venta, Pago
    venta = db.query(Venta).filter(Venta.id == esquema.venta_id).first()
    if not venta:
        raise ValueError("La venta especificada no existe.")
    total_pagado = sum(
        float(monto_aplicado(p)) for p in db.query(Pago).filter(Pago.venta_id == venta.id).all()
    )
    # Resta lo YA devuelto en devoluciones previas: sin esto se podía reembolsar
    # N veces la misma venta (cada devolución generaba una SALIDA de caja).
    total_ya_devuelto = sum(
        float(d.monto_en_moneda_base or 0)
        for d in db.query(model.DevolucionVenta).filter(model.DevolucionVenta.venta_id == venta.id).all()
    )
    monto_devuelto_base = round(
        Decimal(str(esquema.monto_devuelto)) * Decimal(str(esquema.tasa_cambio or 1.0)), 2
    )
    if monto_devuelto_base + Decimal(str(round(total_ya_devuelto, 2))) > Decimal(str(total_pagado)) + Decimal("0.01"):
        raise ValueError(
            f"El monto devuelto ({monto_devuelto_base:,.2f} COP, ya se han devuelto "
            f"{total_ya_devuelto:,.2f}) excede lo cobrado en la venta "
            f"({total_pagado:,.2f} COP). No se puede devolver más de lo pagado."
        )

    datos = esquema.model_dump()
    datos["monto_en_moneda_base"] = monto_devuelto_base
    obj = model.DevolucionVenta(**datos)
    db.add(obj)
    db.flush()

    # 2. El reembolso SALE de la misma cuenta por la que se cobró (último pago).
    #    Sin esto, la devolución era solo un número en el ER: el dinero cobrado
    #    permanecía en caja y se contaba dos veces.
    ultimo_pago = db.query(Pago).filter(Pago.venta_id == venta.id).order_by(Pago.id.desc()).first()
    if ultimo_pago and ultimo_pago.metodo_pago:
        from app.core.caja import registrar_movimiento_caja
        registrar_movimiento_caja(
            db,
            codigo=ultimo_pago.metodo_pago,
            tipo="SALIDA",
            monto=float(esquema.monto_devuelto),
            moneda_id=esquema.moneda_id,
            tasa_cambio=float(esquema.tasa_cambio or 1.0),
            fecha=esquema.fecha,
            referencia=f"Devolución venta #{venta.id}",
            concepto=esquema.motivo or f"Devolución de la venta #{venta.id}",
            persona_entidad=venta.cliente.nombre if venta.cliente else None,
        )

    db.commit()
    db.refresh(obj)
    return obj

def eliminar_devolucion(db: Session, devolucion_id: int) -> bool:
    obj = db.query(model.DevolucionVenta).filter(model.DevolucionVenta.id == devolucion_id).first()
    if not obj:
        return False
    # Revertir el reembolso de caja (ENTRADA de vuelta) para no dejar egresos fantasma.
    from app.modules.reports.model import MovimientoCaja
    db.query(MovimientoCaja).filter(
        MovimientoCaja.referencia == f"Devolución venta #{obj.venta_id}"
    ).delete(synchronize_session=False)
    db.delete(obj)
    db.commit()
    return True
