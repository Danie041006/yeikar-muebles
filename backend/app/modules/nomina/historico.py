"""Registro de planillas pagadas, con las cifras originales del Libro."""

from sqlalchemy.orm import Session

from app.modules.gastos.model import Gasto
from app.modules.nomina.historico_schemas import CajaHistorica, ImportarNominaHistorica, NominaHistorica
from app.modules.nomina.model import Nomina, NominaDetalle
from app.modules.nomina.service import nominas_vigentes_en_rango
from app.modules.reports.model import MovimientoCaja


def _caja_registrada(db: Session, entrada: ImportarNominaHistorica) -> CajaHistorica:
    movimiento = db.query(MovimientoCaja).filter(
        MovimientoCaja.id == entrada.movimiento_id,
        MovimientoCaja.tipo == "SALIDA",
        MovimientoCaja.transferencia_id.is_(None),
        MovimientoCaja.pago_id.is_(None),
        MovimientoCaja.moneda.has(codigo="COP"),
        MovimientoCaja.metodo_caja.has(codigo=entrada.cuenta_codigo),
        MovimientoCaja.fecha == entrada.fecha_pago,
        MovimientoCaja.monto == entrada.monto_caja,
        MovimientoCaja.referencia == f"Gasto #{entrada.gasto_id}",
    ).one_or_none()
    if movimiento is None:
        raise ValueError(f"La salida de caja #{entrada.movimiento_id} cambió o no coincide con la referencia.")
    gasto_id = db.query(Gasto.id).filter(
        Gasto.id == entrada.gasto_id, Gasto.monto == movimiento.monto,
        Gasto.moneda_id == movimiento.moneda_id, Gasto.fecha == movimiento.fecha,
    ).scalar()
    if gasto_id is None:
        raise ValueError(f"El gasto #{entrada.gasto_id} no coincide con la salida de caja.")
    return CajaHistorica(
        movimiento_id=movimiento.id, gasto_id=gasto_id, fecha=movimiento.fecha,
        cuenta_id=movimiento.metodo_caja_id, cuenta=movimiento.metodo_caja.nombre, monto=movimiento.monto,
    )


def _validar_periodo_y_gasto(db: Session, entrada: ImportarNominaHistorica) -> None:
    if nominas_vigentes_en_rango(db, entrada.periodo_desde, entrada.periodo_hasta).first():
        raise ValueError(f"Ya existe una nómina en el período {entrada.periodo_desde} a {entrada.periodo_hasta}.")
    if db.query(NominaDetalle.id).filter(NominaDetalle.gasto_id == entrada.gasto_id).first():
        raise ValueError(f"El gasto #{entrada.gasto_id} ya pertenece a una nómina pagada en el sistema.")


def preparar_nomina_historica(db: Session, entrada: ImportarNominaHistorica) -> Nomina:
    """Devuelve la captura existente o una nómina histórica aún sin persistir."""
    caja = _caja_registrada(db, entrada)
    historico = NominaHistorica(
        planilla=entrada.planilla, caja=caja,
        diferencia=entrada.planilla.total_pagado - caja.monto, motivo_diferencia=entrada.motivo_diferencia,
    )
    anterior = db.query(Nomina).filter(Nomina.movimiento_caja_historico_id == caja.movimiento_id).one_or_none()
    if anterior is not None:
        if (
            anterior.periodo_desde == entrada.periodo_desde
            and anterior.periodo_hasta == entrada.periodo_hasta
            and NominaHistorica.model_validate(anterior.historico) == historico
        ):
            return anterior
        raise ValueError(f"La salida #{caja.movimiento_id} ya está vinculada a otra captura.")

    _validar_periodo_y_gasto(db, entrada)
    return Nomina(
        periodo_desde=entrada.periodo_desde,
        periodo_hasta=entrada.periodo_hasta,
        estado="HISTORICA",
        descripcion="Importada de planilla semanal",
        total_nomina=caja.monto,
        movimiento_caja_historico_id=caja.movimiento_id,
        historico=historico.model_dump(mode="json"),
    )
