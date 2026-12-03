from pydantic import BaseModel, Field, model_validator
from datetime import date, datetime
from uuid import UUID
from typing import List, Optional
from app.modules.clients.schemas import ClientResponse
from app.modules.catalogos.schemas import MonedaResponse
from app.modules.productos.schemas import ProductoResponse, MaterialResponse
from app.modules.adjuntos.schemas import AdjuntoInfo

# ------------------------------------------------------------
# Detalle Venta
# ------------------------------------------------------------
class DetalleVentaBase(BaseModel):
    cantidad: float = Field(..., gt=0)
    precio: float = Field(..., ge=0)
    # Unidad vendida (cm/m³) y equivalencia en la unidad del inventario.
    unidad_captura: Optional[str] = Field(None, pattern=r"^(M|CM)$")
    cantidad_base: Optional[float] = Field(None, gt=0)

class DetalleVentaCreate(DetalleVentaBase):
    venta_id: int
    producto_id: Optional[int] = None
    material_id: Optional[int] = None
    tipo_item: str = Field("FABRICADO", pattern=r"^(FABRICADO|REVENTA|INSUMO|REPARACION|SERVICIO)$")
    costo_unitario: Optional[float] = None
    porcentaje_ganancia: Optional[float] = None
    descuento: Optional[float] = 0.0
    descripcion_especifica: Optional[str] = None

    @model_validator(mode="after")
    def _validate_item(self):
        if self.tipo_item == "INSUMO":
            if not self.material_id:
                raise ValueError("material_id es requerido para tipo_item INSUMO")
            if self.producto_id:
                raise ValueError("producto_id no debe enviarse para tipo_item INSUMO")
        elif self.tipo_item in ("REPARACION", "SERVICIO"):
            if self.producto_id:
                raise ValueError("producto_id no debe enviarse para tipo_item REPARACION/SERVICIO")
            if self.material_id:
                raise ValueError("material_id no debe enviarse para tipo_item REPARACION/SERVICIO")
            if not (self.descripcion_especifica or self.observaciones):
                raise ValueError("La descripción es obligatoria para tipo_item REPARACION/SERVICIO")
        else:
            if not self.producto_id:
                raise ValueError("producto_id es requerido para tipo_item FABRICADO/REVENTA")
        return self

class DetalleVentaResponse(DetalleVentaBase):
    id: int
    venta_id: int
    producto_id: Optional[int] = None
    material_id: Optional[int] = None
    tipo_item: str = "FABRICADO"
    costo_unitario: Optional[float] = None
    costo_moneda_id: Optional[int] = None
    porcentaje_ganancia: Optional[float] = None
    utilidad: Optional[float] = None
    descuento: Optional[float] = None
    descripcion_especifica: Optional[str] = None
    es_obsequio: bool = False
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    producto: Optional[ProductoResponse] = None
    material: Optional[MaterialResponse] = None

    class Config:
        from_attributes = True


# ------------------------------------------------------------
# Pago (Abono)
# ------------------------------------------------------------
class PagoBase(BaseModel):
    fecha: datetime
    monto: float = Field(..., gt=0, allow_inf_nan=False)
    metodo_pago: str  
    referencia: Optional[str] = None
    observaciones: Optional[str] = None

class PagoCreate(PagoBase):
    venta_id: int
    moneda_id: int
    # Fecha del cobro. Si se omite (o viene null), el servidor guarda HOY en
    # hora Venezuela: a veces el abono ocurrió antes y el usuario la elige.
    fecha: Optional[datetime] = None
    # Tasa de cambio respecto a la moneda base de la venta.
    # Debe indicarse cuando la moneda del pago difiere de la moneda de la venta.
    # Ej: si la venta es en COP y el pago es en USD, tasa_cambio = TRM del día (ej: 4200.0)
    # Si las monedas coinciden, se puede omitir (se asume 1.0).
    tasa_cambio: Optional[float] = Field(None, gt=0, description="TRM/tasa de conversión. Requerido si moneda_id difiere de la moneda de la venta.")
    confirmar_excedente: bool = False
    saldo_confirmado: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    operacion_id: Optional[UUID] = None

class PagoUpdate(BaseModel):
    """Corrección de un cobro ya registrado.

    Se pueden ajustar fecha, monto, cuenta de caja (`metodo_pago`), tasa de
    cambio (solo si la moneda del pago difiere de la de la venta), referencia
    y observaciones. El servicio recalcula el equivalente en moneda de la
    venta, actualiza el movimiento de caja y deja el antes/después en la
    auditoría. La moneda del pago NO se cambia desde aquí.
    """
    fecha: Optional[datetime] = None
    monto: Optional[float] = Field(None, gt=0)
    # Código de la cuenta de caja (metodo_caja.codigo). Debe ser una cuenta
    # activa de la MISMA moneda del pago.
    metodo_pago: Optional[str] = None
    # Tasa de conversión pago → moneda de la venta. Solo aplica si la moneda
    # del pago es distinta a la de la venta.
    tasa_cambio: Optional[float] = Field(None, gt=0)
    motivo_correccion: Optional[str] = Field(None, max_length=500)
    referencia: Optional[str] = None
    observaciones: Optional[str] = None
    confirmar_excedente: bool = False
    saldo_confirmado: Optional[float] = Field(None, ge=0, allow_inf_nan=False)


class PagoCorreccionResponse(BaseModel):
    """Cambio de monto de un abono, visible en Ventas y Cobros."""
    id: int
    pago_id: int
    usuario_id: Optional[int] = None
    usuario_nombre: Optional[str] = None
    monto_anterior: float
    monto_nuevo: float
    monto_base_anterior: float
    monto_base_nuevo: float
    motivo: Optional[str] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class PagoResponse(PagoBase):
    id: int
    venta_id: int
    moneda_id: int
    tasa_cambio: float
    monto_en_moneda_base: float
    monto_aplicado: Optional[float] = None
    tipo: str = "COBRO"
    saldo_favor_generado: float = 0.0
    creado_por_id: Optional[int] = None
    creador_nombre: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    moneda: Optional[MonedaResponse] = None
    # Comprobantes digitales del pago (adjuntos tipo PAGO)
    recibos: List[AdjuntoInfo] = []
    # Correcciones de monto (más reciente al final). Solo se muestran en
    # Ventas y Cobros; la cotización ignora esta lista.
    correcciones: List[PagoCorreccionResponse] = []

    class Config:
        from_attributes = True


# ------------------------------------------------------------
# Descuento de cobro (rebaja que resta del saldo sin mover caja)
# ------------------------------------------------------------
class DescuentoBase(BaseModel):
    fecha: datetime
    monto: float = Field(..., gt=0)
    motivo: Optional[str] = None
    observaciones: Optional[str] = None

class DescuentoCreate(DescuentoBase):
    venta_id: int
    moneda_id: int
    # Tasa de cambio respecto a la moneda de la venta.
    # Debe indicarse cuando la moneda del descuento difiere de la moneda de la venta
    # (misma regla que en PagoCreate). Si coinciden, se puede omitir (se asume 1.0).
    tasa_cambio: Optional[float] = Field(None, gt=0, description="TRM/tasa de conversión. Requerido si moneda_id difiere de la moneda de la venta.")

class DescuentoResponse(DescuentoBase):
    id: int
    venta_id: int
    moneda_id: int
    tasa_cambio: float
    monto_en_moneda_base: float
    creado_por_id: Optional[int] = None
    creador_nombre: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    moneda: Optional[MonedaResponse] = None

    class Config:
        from_attributes = True


# ------------------------------------------------------------
# Venta (Factura)
# ------------------------------------------------------------
class VentaBase(BaseModel):
    fecha: date
    observaciones: Optional[str] = None

class VentaCreate(BaseModel):
    pedido_id: int
    # Si no se indica, se usa la moneda de la cotización que originó el pedido.
    moneda_id: Optional[int] = None
    fecha: Optional[date] = None
    observaciones: Optional[str] = None

class VentaUpdate(BaseModel):
    estado: Optional[str] = None
    observaciones: Optional[str] = None

class VentaResponse(VentaBase):
    id: int
    pedido_id: int
    cliente_id: int
    moneda_id: int
    total: float
    estado: str  # PENDIENTE, ABONADA, PAGADA, CANCELADA
    tasa_cambio: float
    total_en_moneda_base: Optional[float] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    creado_por_id: Optional[int] = None
    actualizado_por_id: Optional[int] = None
    creador_nombre: Optional[str] = None
    cliente: Optional[ClientResponse] = None
    moneda: Optional[MonedaResponse] = None
    # Estado del pedido vinculado (ENTREGADO = ya despachado): la UI de
    # "Cuentas por cobrar" separa entregados de en-proceso con este campo.
    pedido_estado: Optional[str] = None

    class Config:
        from_attributes = True

class VentaDetalleResponse(VentaResponse):
    detalles: List[DetalleVentaResponse] = []
    pagos: List[PagoResponse] = []
    descuentos: List[DescuentoResponse] = []
    total_pagado: float = 0.0
    total_descontado: float = 0.0
    saldo_pendiente: float = 0.0


# ------------------------------------------------------------
# Cuentas por Cobrar
# ------------------------------------------------------------
class ItemDeudaResponse(BaseModel):
    """Renglón del pedido que explica la deuda (por qué debe lo que debe)."""
    descripcion: str
    cantidad: float
    precio: float


class CuentaPorCobrarResponse(BaseModel):
    venta_id: int
    pedido_id: int
    cliente_nombre: str
    fecha: date
    total: float
    total_pagado: float
    total_descontado: float = 0.0
    saldo_pendiente: float
    moneda_codigo: str
    pedido_estado: Optional[str] = None
    # Cantidad de comprobantes adjuntos a los pagos de esta venta.
    recibos_count: int = 0
    # Renglones del pedido (venta → pedido → cotización) para ver el motivo.
    items: List[ItemDeudaResponse] = []

    class Config:
        from_attributes = True


# ------------------------------------------------------------
# Deuda por categoría (reporte de solo lectura)
# ------------------------------------------------------------
class CategoriaDeudaResponse(BaseModel):
    categoria: str
    total: float
    pagado: float
    saldo: float


class ClienteDeudaResponse(BaseModel):
    cliente_id: int
    cliente_nombre: str
    total: float
    pagado: float
    saldo: float
    categorias: List[CategoriaDeudaResponse]


class ClienteDuplicadoResponse(BaseModel):
    cliente_id: int
    cliente_nombre: str
    saldo: float


class GrupoDuplicadoResponse(BaseModel):
    clave: str
    clientes: List[ClienteDuplicadoResponse]
    saldo_total: float


class ReporteMonedaDeudaResponse(BaseModel):
    moneda_codigo: str
    total_saldo: float
    total_clientes: int
    clientes: List[ClienteDeudaResponse]
    posibles_duplicados: List[GrupoDuplicadoResponse]


class ReporteDeudaCategoriaResponse(BaseModel):
    monedas: List[ReporteMonedaDeudaResponse]
