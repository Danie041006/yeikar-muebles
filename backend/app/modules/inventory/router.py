from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError, ProgrammingError
from typing import List, Optional
from decimal import Decimal
from datetime import date

from app.db.session import get_db
from app.modules.users.router import get_current_user
from app.modules.users.model import Usuario
from app.modules.users.deps import es_admin_user, obtener_accesos_usuario, require_module
from app.modules.inventory import service, schemas
from app.modules.inventory import cierre as cierre_service

router = APIRouter(prefix="/inventario", tags=["Inventario"], dependencies=[Depends(require_module('inventario'))])


@router.get("/", response_model=List[schemas.InventarioResponse])
def listar_inventario(
    material_id: Optional[int] = Query(None),
    ubicacion_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Lista el stock actual de materiales (opcionalmente filtrado)."""
    return service.obtener_inventario(db, material_id, ubicacion_id)


@router.get("/alertas", response_model=List[schemas.AlertaStockResponse])
def alertas_stock(
    umbral: float = Query(5.0, description="Stock mínimo para considerar alerta"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Devuelve materiales con stock <= umbral."""
    return service.obtener_alertas_stock(db, umbral=Decimal(str(umbral)))


@router.post("/movimiento", response_model=schemas.MovimientoResponse, status_code=201)
def crear_movimiento(
    movimiento: schemas.MovimientoCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """
    Registra un movimiento de inventario (entrada, salida, ajuste, daño, devolución)
    y actualiza el stock automáticamente.
    """
    try:
        mov = service.registrar_movimiento(db, movimiento, usuario=current_user)
        db.commit()
        db.refresh(mov)
        return mov
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except IntegrityError:
        raise HTTPException(status_code=409, detail="El movimiento de inventario entró en conflicto con otra operación simultánea")


@router.get("/movimiento/{movimiento_id}", response_model=schemas.MovimientoDetalleResponse)
def ver_movimiento(
    movimiento_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Entrada + desglose de pagos, para el formulario de corrección."""
    mov = service.obtener_movimiento_inventario(db, movimiento_id)
    if mov is None:
        raise HTTPException(status_code=404, detail="Movimiento de inventario no encontrado")
    respuesta = schemas.MovimientoDetalleResponse.model_validate(mov)
    respuesta.pagos = service.pagos_de_entrada_para_detalle(db, mov)
    try:
        respuesta.pago_llevada = service.pago_llevada_para_detalle(db, mov)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return respuesta


@router.put("/movimiento/{movimiento_id}", response_model=schemas.MovimientoResponse)
def actualizar_movimiento(
    movimiento_id: int,
    movimiento: schemas.MovimientoUpdate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Corrige una ENTRADA manual: stock, gasto y salida de caja en una sola transacción."""
    try:
        mov = service.actualizar_movimiento_inventario(
            db, movimiento_id, movimiento, usuario=current_user
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if mov is None:
        raise HTTPException(status_code=404, detail="Movimiento de inventario no encontrado")
    return mov


@router.delete("/movimiento/{movimiento_id}", status_code=204)
def anular_movimiento(
    movimiento_id: int,
    motivo: Optional[str] = Query(None, max_length=500),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Anula una ENTRADA manual y revierte stock, gasto y salida de caja."""
    try:
        exito = service.anular_movimiento_inventario(
            db, movimiento_id, usuario=current_user, motivo=motivo
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not exito:
        raise HTTPException(status_code=404, detail="Movimiento de inventario no encontrado")
    return None


@router.get("/movimientos/material/{material_id}", response_model=List[schemas.MovimientoResponse])
def movimientos_por_material(
    material_id: int,
    limit: int = 100,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Obtiene el historial de movimientos (kardex) de un material específico."""
    movimientos = service.obtener_movimientos_por_material(db, material_id, limit)
    return movimientos


@router.get("/material/{material_id}/costo-unitario-real")
def costo_unitario_real_material(
    material_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """
    Costo real por unidad de un material: compra + "la pasada" (llevada/flete)
    prorrateada sobre las unidades de la última entrada. Útil para vender
    insumos sueltos sabiendo cuánto costó realmente cada unidad.
    """
    try:
        return service.costo_unitario_real_material(db, material_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


# =========================================================================
# Inventario de PRODUCTOS (terminados / de reventa)
# =========================================================================

@router.get("/productos", response_model=List[schemas.ProductoInventarioResponse])
def listar_inventario_productos(
    producto_id: Optional[int] = Query(None),
    ubicacion_id: Optional[int] = Query(None),
    solo_reventa: bool = Query(False, description="Solo productos de reventa (colchones, neveras, etc.)"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Lista el stock actual de productos (terminados / de reventa)."""
    return service.obtener_inventario_productos(db, producto_id, ubicacion_id, solo_reventa=solo_reventa)


@router.get("/productos/alertas", response_model=List[schemas.AlertaStockProductoResponse])
def alertas_stock_productos(
    umbral: float = Query(8.0, description="Stock mínimo de respaldo si el producto no tiene configurado"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Devuelve productos con stock <= su stock_minimo."""
    return service.obtener_alertas_stock_productos(db, umbral=Decimal(str(umbral)))


@router.get("/cierre", response_model=schemas.CierreInventarioResponse)
def obtener_cierre_inventario(
    mes: str = Query(..., description="Mes del cierre en formato YYYY-MM"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Cierre de inventario de reventa y plásticos al último día del mes.

    Reconstruye el stock desde el kardex (sin tocar existencias) y valoriza a
    costo y a precio de venta, separado por moneda y por categoría.
    """
    try:
        return cierre_service.obtener_cierre_inventario(db, mes)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/producto/movimiento", response_model=schemas.MovimientoProductoResponse, status_code=201)
def crear_movimiento_producto(
    movimiento: schemas.MovimientoProductoCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """
    Registra un movimiento de inventario de producto (entrada con costo unitario
    opcional, salida, ajuste, daño, devolución) y actualiza stock + costo promedio.
    """
    try:
        mov = service.registrar_movimiento_producto(db, movimiento, usuario=current_user)
        db.commit()
        db.refresh(mov)
        return mov
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except IntegrityError:
        raise HTTPException(status_code=409, detail="El movimiento de inventario entró en conflicto con otra operación simultánea")


@router.get("/movimientos/producto/{producto_id}", response_model=List[schemas.MovimientoProductoResponse])
def movimientos_producto(
    producto_id: int,
    limit: int = 100,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Historial (kardex) de movimientos de un producto."""
    return service.obtener_movimientos_producto(db, producto_id, limit)


# =========================================================================
# Categorías de inventario (desglose en la UI)
# =========================================================================

@router.get("/categorias", response_model=List[dict])
def listar_categorias(
    tipo: Optional[str] = Query(None, description="MATERIAL | PRODUCTO"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    from app.modules.catalogos.model import CategoriaInventario
    query = db.query(CategoriaInventario).filter(CategoriaInventario.activo == True)
    if tipo:
        query = query.filter(CategoriaInventario.tipo == tipo.upper())
    cats = query.order_by(CategoriaInventario.orden, CategoriaInventario.nombre).all()
    return [
        {
            "id": c.id, "nombre": c.nombre, "tipo": c.tipo, "orden": c.orden,
            "parent_id": c.parent_id,
        }
        for c in cats
    ]


@router.post("/categorias", status_code=201)
def crear_categoria(
    datos: dict,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    from app.modules.catalogos.model import CategoriaInventario
    nombre = (datos.get("nombre") or "").strip()
    tipo = (datos.get("tipo") or "MATERIAL").upper()
    if not nombre:
        raise HTTPException(status_code=400, detail="El nombre es obligatorio.")
    if tipo not in ("MATERIAL", "PRODUCTO"):
        raise HTTPException(status_code=400, detail="El tipo debe ser MATERIAL o PRODUCTO.")
    parent_id = datos.get("parent_id")
    parent_id = int(parent_id) if parent_id else None
    if parent_id is not None:
        padre = db.query(CategoriaInventario).filter(CategoriaInventario.id == parent_id).first()
        if not padre:
            raise HTTPException(status_code=400, detail="La categoría padre no existe.")
        if padre.tipo != tipo:
            raise HTTPException(status_code=400, detail="La categoría padre debe ser del mismo tipo.")
    existe = db.query(CategoriaInventario).filter(
        CategoriaInventario.nombre == nombre,
        CategoriaInventario.tipo == tipo,
        CategoriaInventario.parent_id == parent_id,
    ).first()
    if existe:
        raise HTTPException(status_code=409, detail="Ya existe esa categoría.")
    cat = CategoriaInventario(
        nombre=nombre,
        tipo=tipo,
        parent_id=parent_id,
        orden=int(datos.get("orden") or 0),
    )
    db.add(cat)
    db.commit()
    db.refresh(cat)
    return {
        "id": cat.id, "nombre": cat.nombre, "tipo": cat.tipo, "orden": cat.orden,
        "parent_id": cat.parent_id,
    }


# =========================================================================
# Libro de Entradas y Salidas (control operativo por rango de fechas)
# =========================================================================

@router.get("/libro", response_model=schemas.LibroEntradasSalidasResponse)
def libro_entradas_salidas(
    desde: date = Query(..., description="Fecha inicial (YYYY-MM-DD)"),
    hasta: date = Query(..., description="Fecha final, inclusive (YYYY-MM-DD)"),
    lado: str = Query(..., description="ENTRADAS | SALIDAS"),
    tipo_item: str = Query("TODOS", description="TODOS | MATERIAL | PRODUCTO | CRUDO"),
    zona: Optional[str] = Query(None, description="Zona/departamento del taller (EBANISTERIA, PINTURA, GENERAL, …)"),
    buscar: Optional[str] = Query(None, description="Filtra por nombre del ítem"),
    categoria_id: Optional[int] = Query(None, description="Filtra por categoría de inventario (ej. PLÁSTICOS)"),
    tipo_producto_id: Optional[int] = Query(None, description="Filtra productos por tipo (ej. Revendido)"),
    limite: int = Query(5000, ge=1, le=5000, description="Máximo de filas devueltas"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Entradas o salidas de inventario (materiales, productos y crudo) en un
    rango de fechas, con zona del taller y origen de cada movimiento."""
    try:
        return service.obtener_libro_entradas_salidas(
            db,
            service.ConsultaLibro(
                desde=desde,
                hasta=hasta,
                lado=lado,
                tipo_item=tipo_item,
                zona=zona,
                buscar=buscar,
                limite=limite,
                categoria_id=categoria_id,
                tipo_producto_id=tipo_producto_id,
            ),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post(
    "/compra-multiple",
    response_model=schemas.CompraInventarioMultipleResponse,
    status_code=201,
)
def crear_compra_multiple(
    datos: schemas.CompraInventarioMultipleCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Registra una factura de inventario con varios artículos y formas de pago."""
    accesos = obtener_accesos_usuario(db, current_user)
    if not es_admin_user(current_user):
        necesita_materiales = any(linea.nuevo_material for linea in datos.lineas)
        necesita_productos = any(linea.nuevo_producto for linea in datos.lineas)
        if necesita_materiales and not accesos.get("materiales", False):
            raise HTTPException(status_code=403, detail="No tienes permiso para crear materiales desde una compra.")
        if necesita_productos and not accesos.get("productos", False):
            raise HTTPException(status_code=403, detail="No tienes permiso para crear productos desde una compra.")

    try:
        resultado = service.crear_compra_inventario_multiple(db, datos, usuario=current_user)
        db.commit()
        return resultado
    except PermissionError as e:
        db.rollback()
        raise HTTPException(status_code=403, detail=str(e)) from e
    except ValueError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="La compra tuvo un conflicto al guardar. No se registró ningún renglón ni pago; vuelve a intentarlo.",
        )
    except ProgrammingError as e:
        db.rollback()
        error_bd = str(e.orig).lower()
        sqlstate = (
            getattr(e.orig, "sqlstate", None)
            or getattr(e.orig, "pgcode", None)
            or getattr(getattr(e.orig, "diag", None), "sqlstate", None)
        )
        if sqlstate == "42P01" and "compra_inventario_multiple" in error_bd:
            raise HTTPException(
                status_code=503,
                detail=(
                    "La base de datos todavía no tiene instalada la migración de compras múltiples. "
                    "Un administrador debe ejecutar las migraciones pendientes y luego puedes reintentar esta compra."
                ),
            ) from e
        raise


@router.get("/entradas")
def entradas_registradas(
    response: Response,
    buscar: Optional[str] = Query(None, max_length=150),
    offset: int = Query(0, ge=0),
    limite: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    from app.modules.inventory.entrada_edicion import listar_entradas

    entradas, total = listar_entradas(db, current_user, {"buscar": buscar, "offset": offset, "limite": limite})
    response.headers["X-Total-Count"] = str(total)
    return entradas


@router.get("/entradas/{compra_id}")
def detalle_entrada(
    compra_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    from app.modules.inventory.entrada_edicion import obtener_entrada

    try:
        entrada = obtener_entrada(db, compra_id, current_user)
        if entrada is None:
            raise HTTPException(status_code=404, detail="La entrada no existe.")
        return entrada
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.put("/entradas/{compra_id}")
def corregir_entrada_inventario(
    compra_id: int,
    solicitud: schemas.CorreccionEntradaCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    from app.modules.inventory.entrada_edicion import ConflictoEntrada, corregir_entrada

    # Crear artículos desde una corrección exige los mismos permisos que el alta.
    accesos = obtener_accesos_usuario(db, current_user)
    if not es_admin_user(current_user):
        for campo, modulo in (("nuevo_material", "materiales"), ("nuevo_producto", "productos")):
            if any(getattr(linea, campo) for linea in solicitud.entrada.lineas) and not accesos.get(modulo, False):
                raise HTTPException(status_code=403, detail=f"No tienes permiso para crear {modulo}.")
    try:
        respuesta = corregir_entrada(db, compra_id, solicitud, current_user)
        db.commit()
        return respuesta
    except PermissionError as e:
        db.rollback()
        raise HTTPException(status_code=403, detail=str(e)) from e
    except ConflictoEntrada as e:
        db.rollback()
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ValueError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e)) from e
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(status_code=409, detail="La entrada cambió mientras se corregía. Recarga y revisa los datos; no se aplicó la corrección.") from e


@router.delete("/entradas/{compra_id}", status_code=204)
def eliminar_entrada_inventario(
    compra_id: int,
    motivo: str = Query(..., min_length=3, max_length=500, description="Motivo de la eliminación"),
    version: Optional[int] = Query(None, ge=1, description="Versión vista por el usuario"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Elimina una entrada agrupada y revierte stock, caja/gastos y deuda fiada.

    Requiere Dueño/Administrador o Inventario en modo gestionar (Paola).
    """
    from app.modules.inventory.entrada_edicion import ConflictoEntrada, eliminar_entrada

    try:
        eliminar_entrada(db, compra_id, usuario=current_user, motivo=motivo, version=version)
        db.commit()
    except PermissionError as e:
        db.rollback()
        raise HTTPException(status_code=403, detail=str(e)) from e
    except ConflictoEntrada as e:
        db.rollback()
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ValueError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e)) from e
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(status_code=409, detail="La entrada cambió mientras se eliminaba. Recarga y revisa los datos; no se eliminó nada.") from e
