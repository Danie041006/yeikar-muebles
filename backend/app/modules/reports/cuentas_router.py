from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from typing import List, Optional
from datetime import date

from app.db.session import get_db
from app.modules.users.router import get_current_user
from app.modules.users.model import Usuario
from app.modules.users.deps import require_module, require_any_module
from app.modules.reports import service, schemas
from app.modules.reports import libro_caja
from app.modules.reports.model import MovimientoCaja, MetodoCaja
from app.modules.adjuntos.service import adjuntos_info
from app.modules.adjuntos.schemas import AdjuntoInfo

router = APIRouter(prefix="/cuenta", tags=["cuentas"], dependencies=[Depends(require_module('cuentas'))])

# Catálogo MÍNIMO de cuentas para formularios operativos (inventario, gastos,
# compras, nómina). No expone saldos ni movimientos: quien no tiene el módulo
# `cuentas` solo ve nombre y moneda para poder indicar de dónde salió el dinero.
router_operativo = APIRouter(
    prefix="/cuenta",
    tags=["cuentas"],
    dependencies=[Depends(require_any_module("inventario", "gastos", "compras", "nomina"))],
)


@router_operativo.get("/operativas", response_model=List[schemas.MetodoCajaResponse])
def get_cuentas_operativas(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Cuentas activas (id, nombre, moneda) para elegir el origen/destino del
    dinero en un formulario. Sin saldos ni historial."""
    return (
        db.query(MetodoCaja)
        .filter(MetodoCaja.activo.is_(True))
        .order_by(MetodoCaja.orden, MetodoCaja.nombre)
        .all()
    )


# ------------------------------------------------------------
# Resumen de cuentas con saldo por moneda y en COP
# ------------------------------------------------------------
@router.get("/", response_model=List[schemas.ResumenCuentaResponse])
@router.get("/resumen", response_model=List[schemas.ResumenCuentaResponse])
def get_resumen_cuentas(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    return service.resumen_cuentas(db)


# ------------------------------------------------------------
# CRUD de cuentas (medios de pago / caja)
# ------------------------------------------------------------
@router.post("/", response_model=schemas.MetodoCajaResponse, status_code=201)
def post_cuenta(
    esquema: schemas.MetodoCajaCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    return service.crear_metodo_caja(db, esquema)


@router.put("/{metodo_id}", response_model=schemas.MetodoCajaResponse)
def put_cuenta(
    metodo_id: int,
    esquema: schemas.MetodoCajaUpdate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    obj = service.actualizar_metodo_caja(db, metodo_id, esquema)
    if not obj:
        raise HTTPException(status_code=404, detail="Cuenta no encontrada")
    return obj


@router.delete("/{metodo_id}", status_code=204)
def delete_cuenta(
    metodo_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    try:
        if not service.eliminar_metodo_caja(db, metodo_id):
            raise HTTPException(status_code=404, detail="Cuenta no encontrada")
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return None


# ------------------------------------------------------------
# Movimientos de una cuenta
# ------------------------------------------------------------
@router.get("/movimientos", response_model=List[schemas.MovimientoCajaResponse])
def get_movimientos_cuenta(
    metodo_caja_id: Optional[int] = Query(None),
    fecha_desde: Optional[date] = Query(None),
    fecha_hasta: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    return service.listar_movimientos_caja(db, metodo_caja_id, fecha_desde, fecha_hasta)


@router.get("/movimiento/{movimiento_id}/comprobantes", response_model=List[AdjuntoInfo])
def get_comprobantes_movimiento(
    movimiento_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Comprobantes del pago de venta que originó este movimiento de caja.

    Se expone bajo el módulo Cuentas para que quien ve el libro pueda abrir la
    imagen sin necesitar permisos de Ventas. Si el movimiento no viene de un
    pago (manual, gasto o transferencia), devuelve una lista vacía.
    """
    mov = db.query(MovimientoCaja).filter(MovimientoCaja.id == movimiento_id).first()
    if not mov:
        raise HTTPException(status_code=404, detail="Movimiento no encontrado")
    if not mov.pago_id:
        return []
    return adjuntos_info(db, "PAGO", mov.pago_id)


@router.post("/{metodo_id}/movimiento", response_model=schemas.MovimientoCajaResponse, status_code=201)
def post_movimiento_cuenta(
    metodo_id: int,
    esquema: schemas.MovimientoCajaCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    if esquema.metodo_caja_id != metodo_id:
        raise HTTPException(status_code=400, detail="El método de caja de la URL no coincide con el del cuerpo")
    try:
        return service.crear_movimiento_caja(db, esquema, usuario_id=current_user.id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# ------------------------------------------------------------
# Transferencias entre cuentas
# ------------------------------------------------------------
@router.get("/tasa-transferencia", response_model=schemas.TasaTransferenciaResponse)
def get_tasa_transferencia(
    cuenta_origen_id: int = Query(...),
    cuenta_destino_id: int = Query(...),
    fecha: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Tasa sugerida (destino por origen) para prellenar el formulario."""
    try:
        return service.tasa_transferencia(db, cuenta_origen_id, cuenta_destino_id, fecha)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/transferencia", response_model=schemas.TransferenciaResponse, status_code=201)
def post_transferencia(
    esquema: schemas.TransferenciaCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    try:
        return service.crear_transferencia(db, esquema, usuario_id=current_user.id)
    except service.SaldoInsuficienteError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/transferencias", response_model=List[schemas.TransferenciaResponse])
def get_transferencias(
    fecha_desde: Optional[date] = Query(None),
    fecha_hasta: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    return service.listar_transferencias(db, fecha_desde, fecha_hasta)


@router.put("/movimiento/{movimiento_id}", response_model=schemas.MovimientoCajaResponse)
def put_movimiento_cuenta(
    movimiento_id: int,
    esquema: schemas.MovimientoCajaUpdate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    try:
        obj = service.actualizar_movimiento_caja(
            db, movimiento_id, esquema, usuario=current_user
        )
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    if not obj:
        raise HTTPException(status_code=404, detail="Movimiento no encontrado")
    return obj


@router.delete("/movimiento/{movimiento_id}", status_code=204)
def delete_movimiento_cuenta(
    movimiento_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    try:
        eliminado = service.eliminar_movimiento_caja(
            db, movimiento_id, usuario=current_user
        )
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    if not eliminado:
        raise HTTPException(status_code=404, detail="Movimiento no encontrado")
    return None


# ------------------------------------------------------------
# Importación del libro de caja (texto pegado desde Excel)
# ------------------------------------------------------------
@router.get("/libro", response_model=schemas.LibroCajaVistaResponse)
def get_libro_caja(
    metodo_caja_id: int = Query(..., description="Cuenta de caja"),
    fecha_desde: Optional[date] = Query(None),
    fecha_hasta: Optional[date] = Query(None),
    moneda: Optional[str] = Query(None, pattern="^[A-Z]{3}$"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Libro de la cuenta con tipo, concepto y saldo corrido (como la hoja)."""
    try:
        return libro_caja.obtener_libro_caja(
            db, metodo_caja_id, fecha_desde, fecha_hasta, moneda_codigo=moneda,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/libro/preview", response_model=schemas.LibroCajaResumen)
def preview_libro_caja(
    esquema: schemas.LibroCajaRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Analiza el texto pegado y devuelve el resumen, sin escribir nada."""
    try:
        return libro_caja.previsualizar_libro(
            db, esquema.texto, esquema.metodo_caja_id
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/libro/importar", response_model=schemas.LibroCajaResumen, status_code=201)
def importar_libro_caja(
    esquema: schemas.LibroCajaImportarRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Crea los movimientos y los gastos del libro en la cuenta indicada."""
    try:
        return libro_caja.importar_libro(
            db,
            texto=esquema.texto,
            metodo_caja_id=esquema.metodo_caja_id,
            usuario=current_user,
            cuadrar_saldo_inicial=esquema.cuadrar_saldo_inicial,
            permitir_saldo_distinto=esquema.permitir_saldo_distinto,
            omitir_duplicados=esquema.omitir_duplicados,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/libro/{periodo}", response_model=schemas.LibroCajaDeshacerResponse)
def deshacer_libro_caja(
    periodo: str,
    metodo_caja_id: int = Query(..., description="Cuenta de la importación"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Borra los movimientos y gastos de una importación (por período)."""
    try:
        return libro_caja.deshacer_importacion(
            db, metodo_caja_id=metodo_caja_id, periodo=periodo, usuario=current_user
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
