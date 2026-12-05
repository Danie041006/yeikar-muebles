# backend/app/modules/inventory/schemas.py
from pydantic import BaseModel, Field, field_validator, model_validator
from datetime import date, datetime
from typing import List, Literal, Optional
from decimal import Decimal
from uuid import UUID

# Zonas del taller para las entradas de insumos (mismas que material.departamento)
DEPARTAMENTOS_VALIDOS = {
    "EBANISTERIA",
    "PREPARACION",
    "PINTURA",
    "TAPICERIA",
    "VIDRIERIA",
    "TERMINACION",
    "OFICINA",
}

# Stock actual (Inventario)
class InventarioResponse(BaseModel):
    id: int
    material_id: int
    material_nombre: Optional[str] = None   
    ubicacion_id: int
    ubicacion_nombre: Optional[str] = None
    cantidad: Decimal
    # Info para la UI: dimensiones de lámina y categoría de inventario
    material_largo_cm: Optional[Decimal] = None
    material_ancho_cm: Optional[Decimal] = None
    material_unidad: Optional[str] = None
    categoria_inventario_id: Optional[int] = None
    categoria_inventario_nombre: Optional[str] = None
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True

# Movimientos

class MovimientoCreate(BaseModel):
    material_id: int
    # Opcional: sin ubicación, el movimiento se registra contra el depósito
    # principal (el formulario de insumos ya no pide almacén; la organización
    # del taller es por departamentos).
    ubicacion_id: Optional[int] = None
    tipo: str = Field(..., pattern="^(ENTRADA|SALIDA|AJUSTE|DAÑO|DANO|DEVOLUCION)$")
    # 0 solo es válido en un AJUSTE (conteo físico de oficina que queda en 0).
    cantidad: Decimal = Field(..., ge=0)
    costo_unitario: Optional[Decimal] = Field(None, gt=0)
    referencia_tipo: Optional[str] = None
    referencia_id: Optional[int] = None
    observaciones: Optional[str] = None
    # "La llevada": flete/aduana que se paga además del valor de la compra
    # para que el insumo entre al país (compra en el exterior). Opcional.
    # En una ENTRADA pagada desde una cuenta se registra como un gasto aparte
    # ("FLETE / LLEVADA") con salida de esa misma caja.
    llevada: Optional[Decimal] = Field(None, ge=0)
    # Compra de contado: si la ENTRADA se paga desde una cuenta de caja, se
    # genera automáticamente un gasto "COMPRA DE INSUMOS" + la salida de esa caja.
    # La tasa es obligatoria cuando la moneda de pago no es COP (insumos en COP):
    # convención "1 [moneda_pago] = X COP".
    pagado_desde_metodo_caja_id: Optional[int] = None
    moneda_pago_id: Optional[int] = None
    tasa_pago: Optional[Decimal] = Field(None, gt=0)
    # Opcionales (solo entradas): proveedor = dónde se compró; cliente = material
    # comprado para un cliente específico. Se puede indicar el id (registro
    # existente) O el nombre libre: si el nombre coincide con un registro, se
    # linkea; si no, queda guardado como texto en el movimiento.
    proveedor_id: Optional[int] = None
    cliente_id: Optional[int] = None
    proveedor_nombre: Optional[str] = None
    cliente_nombre: Optional[str] = None
    # Zona del taller a la que va la compra (solo entradas): EBANISTERIA,
    # PREPARACION, PINTURA, TAPICERIA, VIDRIERIA, TERMINACION. Solo se registra
    # en el movimiento; no cambia material.departamento (NULL = general).
    departamento: Optional[str] = None
    # Quién trajo/entregó la compra (texto libre, solo entradas).
    recibido_por: Optional[str] = Field(None, max_length=150)
    # Quién recibió/consumió el ítem (texto libre, solo salidas de oficina).
    consumido_por: Optional[str] = Field(None, max_length=150)
    # "Fiar": ENTRADA sin pagar de una cuenta → se registra automáticamente una
    # cuenta por pagar (compra + pasada) con el proveedor indicado.
    fiar: Optional[bool] = False
    # % de descuento aplicado (el NETO ya viaja en costo_unitario); queda
    # guardado para mostrarlo en el libro de entradas.
    descuento_porcentaje: Optional[Decimal] = Field(None, ge=0, le=100)
    # Fecha real del movimiento (compra/entrada de un día anterior). Opcional:
    # sin ella se usa HOY en hora VE. No admite fechas futuras. Cuando es hoy
    # se conserva la hora real; cuando es anterior se ancla al mediodía para
    # que el día no se corra por zona horaria.
    fecha: Optional[date] = None
    # Pago(s) de la compra. Si falta, se usan los campos clásicos
    # (pagado_desde_metodo_caja_id + moneda_pago_id + tasa_pago) = UN pago.
    # Con N pagos (compra pagada de dos maneras) se genera un gasto/salida
    # por cada uno y la suma de sus equivalentes en COP debe cuadrar con la
    # compra.
    pagos: Optional[List["PagoEntradaCreate"]] = None
    # Contrato nuevo: los pagos cubren mercancía + flete, sin un cargo extra.
    # False mantiene la compatibilidad con clientes/entradas anteriores.
    pagos_incluyen_llevada: bool = False

    @field_validator("departamento")
    @classmethod
    def _validar_departamento(cls, v: Optional[str]) -> Optional[str]:
        if v in (None, ""):
            return None
        v = v.upper().strip()
        if v not in DEPARTAMENTOS_VALIDOS:
            raise ValueError(f"Departamento inválido: {v}")
        return v

class PagoEntradaCreate(BaseModel):
    """Un pago de una entrada de inventario desde una cuenta de caja.

    `monto` es lo pagado EN LA MONEDA de esa cuenta; `tasa_pago` es
    "1 [moneda del pago] = X COP" (obligatoria si la moneda no es COP).
    """
    metodo_caja_id: int
    moneda_id: int
    monto: Decimal = Field(..., gt=0)
    tasa_pago: Optional[Decimal] = Field(None, gt=0)


class MovimientoUpdate(BaseModel):
    """Corrección de una ENTRADA manual ya registrada.

    Cubre los mismos campos del formulario de entrada: cantidad, precio,
    fecha, proveedor/cliente, zona, quién trajo, observaciones, descuento,
    cuenta(s) de pago, pagos mixtos, flete/llevada y fiar. El material y el
    tipo (ENTRADA) no se cambian: para mover la entrada a otro material se
    anula y se crea de nuevo.
    """

    cantidad: Optional[Decimal] = Field(None, gt=0)
    costo_unitario: Optional[Decimal] = Field(None, ge=0)
    fecha: Optional[date] = None
    proveedor_id: Optional[int] = None
    proveedor_nombre: Optional[str] = None
    cliente_id: Optional[int] = None
    cliente_nombre: Optional[str] = None
    departamento: Optional[str] = None
    recibido_por: Optional[str] = Field(None, max_length=150)
    observaciones: Optional[str] = None
    pagado_desde_metodo_caja_id: Optional[int] = None
    moneda_pago_id: Optional[int] = None
    tasa_pago: Optional[Decimal] = Field(None, gt=0)
    descuento_porcentaje: Optional[Decimal] = Field(None, ge=0, le=100)
    llevada: Optional[Decimal] = Field(None, ge=0)
    fiar: Optional[bool] = None
    pagos: Optional[List["PagoEntradaCreate"]] = None
    pagos_incluyen_llevada: Optional[bool] = None
    motivo_correccion: Optional[str] = Field(None, max_length=500)

    @field_validator("departamento")
    @classmethod
    def _validar_departamento(cls, v: Optional[str]) -> Optional[str]:
        if v in (None, ""):
            return None
        v = v.upper().strip()
        if v not in DEPARTAMENTOS_VALIDOS:
            raise ValueError(f"Departamento inválido: {v}")
        return v


class MovimientoResponse(BaseModel):
    """Salida del kardex: SIN las validaciones de entrada (gt/pattern).

    Los movimientos históricos pueden tener valores que el POST no admite:
    p. ej. la carga inicial de Excel guarda `costo_unitario = 0` y un AJUSTE
    puede quedar en cantidad 0. Validar la respuesta con las reglas de entrada
    tumbaba el kardex completo (500) de esos materiales.
    """
    id: int
    material_id: int
    ubicacion_id: int
    tipo: str
    cantidad: Decimal
    costo_unitario: Optional[Decimal] = None
    referencia_tipo: Optional[str] = None
    referencia_id: Optional[int] = None
    observaciones: Optional[str] = None
    llevada: Optional[Decimal] = None
    pagado_desde_metodo_caja_id: Optional[int] = None
    moneda_pago_id: Optional[int] = None
    tasa_pago: Optional[Decimal] = None
    gasto_id: Optional[int] = None
    llevada_gasto_id: Optional[int] = None
    pagos_incluyen_llevada: bool = False
    proveedor_id: Optional[int] = None
    cliente_id: Optional[int] = None
    proveedor_nombre: Optional[str] = None
    cliente_nombre: Optional[str] = None
    departamento: Optional[str] = None
    recibido_por: Optional[str] = None
    consumido_por: Optional[str] = None
    descuento_porcentaje: Optional[Decimal] = None
    fiar: Optional[bool] = False
    fecha: Optional[datetime] = None
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class PagoEntradaResponse(BaseModel):
    """Un pago (cuenta/moneda/monto) de una entrada de inventario."""
    metodo_caja_id: int
    moneda_id: int
    monto: Decimal
    tasa_pago: Optional[Decimal] = None
    monto_en_moneda_base: Decimal


class MovimientoDetalleResponse(MovimientoResponse):
    """Entrada + desglose de pagos, para precargar el formulario de edición."""
    pagos: List[PagoEntradaResponse] = []
    # Solo entradas antiguas: cargo real del flete, separado de `pagos`.
    pago_llevada: Optional[PagoEntradaResponse] = None


# clase para dar un aviso de que hay productos que tiene stock bajo

class AlertaStockResponse(BaseModel):
    material_id: int
    material_nombre: str
    stock_actual: Decimal
    stock_minimo: Decimal   
    ubicacion_id: int
    ubicacion_nombre: str


# =========================================================================
# Inventario de PRODUCTOS (terminados / de reventa)
# =========================================================================

class ProductoInventarioResponse(BaseModel):
    id: int
    producto_id: int
    producto_nombre: Optional[str] = None
    producto_codigo: Optional[str] = None
    es_reventa: Optional[bool] = None
    ubicacion_id: int
    ubicacion_nombre: Optional[str] = None
    cantidad: Decimal
    costo_promedio: Optional[Decimal] = None
    stock_minimo: Optional[Decimal] = None
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class MovimientoProductoCreate(BaseModel):
    producto_id: int
    ubicacion_id: int
    tipo: str = Field(..., pattern="^(ENTRADA|SALIDA|AJUSTE|DAÑO|DANO|DEVOLUCION)$")
    cantidad: Decimal = Field(..., gt=0)
    costo_unitario: Optional[Decimal] = Field(None, gt=0)
    referencia_tipo: Optional[str] = None
    referencia_id: Optional[int] = None
    observaciones: Optional[str] = None
    # "La llevada": flete/aduana pagada además del valor de compra (opcional).
    # En una ENTRADA pagada desde una cuenta registra el gasto "FLETE / LLEVADA".
    llevada: Optional[Decimal] = Field(None, ge=0)
    # Egreso automático de compra: si la ENTRADA se pagó de contado, indica
    # desde qué cuenta de caja salió el dinero. Con costo + cuenta se genera
    # un gasto "Compra inventario reventa" + la salida de esa caja.
    # Moneda de pago opcional (default: la moneda del producto) y tasa manual
    # "1 [moneda_pago] = X COP" — obligatoria cuando moneda_pago ≠ COP y la del
    # producto tampoco lo es (la tabla de tasas ya no se usa: tasa por operación).
    pagado_desde_metodo_caja_id: Optional[int] = None
    moneda_pago_id: Optional[int] = None
    tasa_pago: Optional[Decimal] = Field(None, gt=0)
    # Opcionales (solo entradas): proveedor = dónde se compró; cliente = producto
    # comprado para un cliente específico. Id o nombre libre, igual que en los
    # movimientos de materiales.
    proveedor_id: Optional[int] = None
    cliente_id: Optional[int] = None
    proveedor_nombre: Optional[str] = None
    cliente_nombre: Optional[str] = None
    # "Fiar": ENTRADA sin pagar → cuenta por pagar (igual que en insumos).
    fiar: Optional[bool] = False
    # % de descuento aplicado (el NETO ya viaja en costo_unitario); queda
    # guardado para mostrarlo en el libro de entradas.
    descuento_porcentaje: Optional[Decimal] = Field(None, ge=0, le=100)
    # Fecha real del movimiento (entrada de un día anterior). Opcional: sin
    # ella se usa HOY en hora VE. No admite fechas futuras.
    fecha: Optional[date] = None
    # Pago(s) de la compra (reventa/plásticos). Si falta, se usan los campos
    # clásicos de arriba (un solo pago). Con N pagos se genera un gasto por
    # cada uno y la suma de lo pagado debe cuadrar con la compra.
    pagos: Optional[List[PagoEntradaCreate]] = None
    pagos_incluyen_llevada: bool = False


class MovimientoProductoResponse(BaseModel):
    """Salida del kardex de productos: sin validaciones de entrada (mismo caso
    que MovimientoResponse: cargas iniciales con costo 0)."""
    id: int
    producto_id: int
    ubicacion_id: int
    tipo: str
    cantidad: Decimal
    costo_unitario: Optional[Decimal] = None
    referencia_tipo: Optional[str] = None
    referencia_id: Optional[int] = None
    observaciones: Optional[str] = None
    llevada: Optional[Decimal] = None
    pagos_incluyen_llevada: bool = False
    pagado_desde_metodo_caja_id: Optional[int] = None
    moneda_pago_id: Optional[int] = None
    tasa_pago: Optional[Decimal] = None
    proveedor_id: Optional[int] = None
    cliente_id: Optional[int] = None
    proveedor_nombre: Optional[str] = None
    cliente_nombre: Optional[str] = None
    fiar: Optional[bool] = False
    fecha: Optional[datetime] = None
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class AlertaStockProductoResponse(BaseModel):
    producto_id: int
    producto_nombre: str
    stock_actual: Decimal
    stock_minimo: Decimal
    ubicacion_id: int
    ubicacion_nombre: str


# =========================================================================
# Libro de Entradas y Salidas (consulta consolidada por rango de fechas)
# =========================================================================

class LibroFilaResponse(BaseModel):
    """Una entrada/salida ya resuelta para el libro: con nombre del ítem,
    zona del taller y etiqueta de origen legibles."""
    id: int
    item_tipo: str          # MATERIAL | PRODUCTO | CRUDO
    item_id: int
    item_nombre: str
    unidad: Optional[str] = None
    categoria: Optional[str] = None
    fecha: datetime
    tipo: str               # ENTRADA | SALIDA | DEVOLUCION | DANO
    cantidad: float
    costo_unitario: Optional[float] = None
    costo_total: Optional[float] = None
    llevada: Optional[float] = None
    zona: str               # EBANISTERIA | PREPARACION | PINTURA | … | GENERAL
    ubicacion: Optional[str] = None
    origen: str             # "Compra #12", "Venta #30", "Producción", "Manual"…
    proveedor: Optional[str] = None
    cliente: Optional[str] = None
    recibido_por: Optional[str] = None
    consumido_por: Optional[str] = None
    observaciones: Optional[str] = None
    # Registro de la compra (solo insumos)
    descuento: Optional[float] = None
    pagado_desde: Optional[str] = None
    # Pago mixto: [{cuenta, moneda, simbolo, monto, tasa, monto_cop}]
    pagos: List[dict] = []
    fiado: bool = False
    fiado_a: Optional[str] = None
    fiado_estado: Optional[str] = None


class LibroZonaResponse(BaseModel):
    zona: str
    label: str
    movimientos: int
    costo: float
    sin_costo: int


class LibroResumenResponse(BaseModel):
    lado: str
    desde: date
    hasta: date
    movimientos: int
    costo_total: float
    movimientos_sin_costo: int
    por_zona: List[LibroZonaResponse]


class LibroEntradasSalidasResponse(BaseModel):
    resumen: LibroResumenResponse
    filas: List[LibroFilaResponse]
    truncado: bool = False


# ── Compra múltiple de inventario ─────────────────────────────────────────

class NuevoMaterialCompra(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=150)
    unidad_medida_id: int = Field(..., gt=0)
    departamento: Optional[str] = None
    categoria_inventario_id: Optional[int] = Field(None, gt=0)
    stock_minimo: Decimal = Field(Decimal("8"), ge=0)
    largo_cm: Optional[Decimal] = Field(None, gt=0)
    ancho_cm: Optional[Decimal] = Field(None, gt=0)

    @field_validator("nombre")
    @classmethod
    def _validar_nombre_material(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("El nombre del material no puede estar vacío.")
        return value.strip()

    @field_validator("departamento")
    @classmethod
    def _validar_departamento_nuevo_material(cls, value: Optional[str]) -> Optional[str]:
        if value in (None, ""):
            return None
        value = value.upper().strip()
        if value not in DEPARTAMENTOS_VALIDOS:
            raise ValueError(f"Departamento inválido: {value}")
        return value


class NuevoProductoReventaCompra(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=150)
    tipo_producto_id: int = Field(..., gt=0)
    moneda_id: int = Field(1, gt=0)
    codigo: Optional[str] = Field(None, max_length=50)
    categoria_inventario_id: Optional[int] = Field(None, gt=0)
    precio_venta_base: Optional[Decimal] = Field(None, ge=0)
    stock_minimo: Decimal = Field(Decimal("8"), ge=0)

    @field_validator("nombre")
    @classmethod
    def _validar_nombre_producto(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("El nombre del producto no puede estar vacío.")
        return value.strip()


class CompraInventarioMultipleLinea(BaseModel):
    linea_id: Optional[UUID] = None
    tipo_item: Literal["MATERIAL", "PRODUCTO"]
    material_id: Optional[int] = Field(None, gt=0)
    producto_id: Optional[int] = Field(None, gt=0)
    nuevo_material: Optional[NuevoMaterialCompra] = None
    nuevo_producto: Optional[NuevoProductoReventaCompra] = None
    cantidad: Decimal = Field(..., gt=0, max_digits=12, decimal_places=4)
    precio_unitario: Decimal = Field(..., gt=0, max_digits=15, decimal_places=2)
    moneda_precio_id: int = Field(1, gt=0)
    tasa_precio_a_cop: Optional[Decimal] = Field(None, gt=0, max_digits=15, decimal_places=6)
    llevada_unitaria: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)
    llevada_total: Optional[Decimal] = Field(None, ge=0, max_digits=15, decimal_places=2)
    descuento_porcentaje: Decimal = Field(Decimal("0"), ge=0, le=100)
    departamento: Optional[str] = None
    ubicacion_id: Optional[int] = Field(None, gt=0)
    cliente_nombre: Optional[str] = Field(None, max_length=150)
    observaciones: Optional[str] = None

    @model_validator(mode="after")
    def _validar_item(self):
        if self.tipo_item == "MATERIAL":
            if (self.material_id is not None) == (self.nuevo_material is not None):
                raise ValueError("Cada renglón de material debe elegir uno existente o completar uno nuevo, no ambos.")
            if self.producto_id is not None or self.nuevo_producto is not None:
                raise ValueError("Un renglón de material no puede incluir datos de producto.")
        else:
            if (self.producto_id is not None) == (self.nuevo_producto is not None):
                raise ValueError("Cada renglón de producto debe elegir uno existente o completar uno nuevo, no ambos.")
            if self.material_id is not None or self.nuevo_material is not None:
                raise ValueError("Un renglón de producto no puede incluir datos de material.")
        if self.departamento:
            self.departamento = self.departamento.upper().strip()
            if self.departamento not in DEPARTAMENTOS_VALIDOS:
                raise ValueError(f"Departamento inválido: {self.departamento}")
        precision_cantidad = Decimal("0.01") if self.tipo_item == "PRODUCTO" else Decimal("0.0001")
        if self.cantidad != self.cantidad.quantize(precision_cantidad):
            decimales = abs(precision_cantidad.as_tuple().exponent)
            raise ValueError(f"La cantidad admite máximo {decimales} decimales.")
        if self.descuento_porcentaje != self.descuento_porcentaje.quantize(Decimal("0.01")):
            raise ValueError("El descuento admite máximo 2 decimales.")
        return self


class CompraInventarioMultiplePagoCreate(BaseModel):
    pago_id: Optional[UUID] = None
    metodo_caja_id: int = Field(..., gt=0)
    monto: Decimal = Field(..., gt=0, max_digits=15, decimal_places=2)
    # 1 unidad de moneda de la cuenta = X COP. COP usa 1.
    tasa_cambio: Optional[Decimal] = Field(None, gt=0)
    # Se anexa al concepto del egreso en caja, después del detalle de la compra.
    observacion: Optional[str] = Field(None, max_length=250)


class CompraInventarioMultipleCreate(BaseModel):
    operacion_id: UUID
    fecha: date
    proveedor_id: Optional[int] = Field(None, gt=0)
    proveedor_nombre: Optional[str] = Field(None, max_length=150)
    recibido_por: Optional[str] = Field(None, max_length=150)
    observaciones: Optional[str] = None
    lineas: List[CompraInventarioMultipleLinea] = Field(..., min_length=1, max_length=100)
    pagos: List[CompraInventarioMultiplePagoCreate] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def _validar_claves(self):
        for etiqueta, claves in (
            ("renglones", [linea.linea_id for linea in self.lineas if linea.linea_id]),
            ("pagos", [pago.pago_id for pago in self.pagos if pago.pago_id]),
        ):
            if len(claves) != len(set(claves)):
                raise ValueError(f"Hay identificadores repetidos entre los {etiqueta}.")
        return self


class CorreccionEntradaCreate(BaseModel):
    operacion_id: UUID
    version: int = Field(..., gt=0)
    motivo: str = Field(..., min_length=3, max_length=500)
    entrada: CompraInventarioMultipleCreate

    @field_validator("motivo")
    @classmethod
    def _validar_motivo(cls, motivo: str) -> str:
        if len(motivo.strip()) < 3:
            raise ValueError("Explica el motivo de la corrección.")
        return motivo.strip()


class CompraInventarioMultipleLineaResponse(BaseModel):
    tipo_item: Literal["MATERIAL", "PRODUCTO"]
    item_id: int
    nombre: str
    cantidad: Decimal
    total_en_moneda_base: Decimal


class CompraInventarioMultipleResponse(BaseModel):
    compra_id: int
    total_en_moneda_base: Decimal
    pagado_en_moneda_base: Decimal
    saldo_en_moneda_base: Decimal
    cuenta_por_pagar_id: Optional[int] = None
    lineas: List[CompraInventarioMultipleLineaResponse]


# ---------------------------------------------------------------------------
# Cierre de inventario (productos de reventa y plásticos) al corte del mes
# ---------------------------------------------------------------------------
class CierreInventarioItem(BaseModel):
    producto_id: int
    nombre: str
    codigo: Optional[str] = None
    categoria: str
    subcategoria: Optional[str] = None
    cantidad: Decimal
    costo_unitario: Optional[Decimal] = None
    valor_costo: Optional[Decimal] = None
    precio_venta: Optional[Decimal] = None
    valor_venta: Optional[Decimal] = None
    sin_costo: bool = False
    # COMPRA = último costo de una entrada; CATALOGO = respaldo del producto.
    costo_origen: Optional[str] = None


class CierreInventarioSubgrupo(BaseModel):
    nombre: str
    items: List[CierreInventarioItem]
    unidades: Decimal = Decimal("0")
    total_costo: Decimal = Decimal("0")
    total_venta: Decimal = Decimal("0")
    productos_sin_costo: int = 0


class CierreInventarioGrupo(BaseModel):
    nombre: str
    subgrupos: List[CierreInventarioSubgrupo]
    unidades: Decimal = Decimal("0")
    total_costo: Decimal = Decimal("0")
    total_venta: Decimal = Decimal("0")
    productos_sin_costo: int = 0


class CierreInventarioMoneda(BaseModel):
    moneda: str
    unidades: Decimal = Decimal("0")
    total_costo: Decimal = Decimal("0")
    total_venta: Decimal = Decimal("0")
    productos_sin_costo: int = 0
    grupos: List[CierreInventarioGrupo] = []


class CierreInventarioResponse(BaseModel):
    mes: str
    desde: date
    hasta: date
    en_curso: bool
    # Productos cuyo kardex replay no coincide con el stock real de hoy. Se
    # avisa para revisarlos; el cierre del mes en curso usa el stock real.
    diferencias_kardex: int = 0
    productos_con_diferencia: List[str] = []
    # Fecha del primer movimiento de productos (para explicar meses sin datos).
    kardex_desde: Optional[date] = None
    por_moneda: List[CierreInventarioMoneda] = []
