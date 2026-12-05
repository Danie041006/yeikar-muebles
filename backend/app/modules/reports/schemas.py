from pydantic import BaseModel, Field
from typing import List, Literal, Optional
from decimal import Decimal
from datetime import date, datetime, time

from app.modules.prestamos.schemas import CobroPrestamoCreate
from app.modules.inventory.schemas import CierreInventarioResponse


# ------------------------------------------------------------
# P&L (existente)
# ------------------------------------------------------------
class PnLDetail(BaseModel):
    moneda: str
    ingresos: Decimal
    gastos: Optional[Decimal]
    balance: Optional[Decimal]
    ingresos_cop: Optional[Decimal] = None
    gastos_cop: Optional[Decimal] = None
    balance_cop: Optional[Decimal] = None

class PnLResponse(BaseModel):
    mes: str
    detalles: List[PnLDetail]

class RentabilidadProductoResponse(BaseModel):
    producto_id: int
    producto_nombre: str
    cantidad_vendida: float
    precio_promedio_venta: float
    costo_promedio_produccion: float
    margen_promedio: float
    moneda: str

class ReportAlertaStockResponse(BaseModel):
    material_id: int
    material_nombre: str
    cantidad_actual: float
    umbral: float
    unidad_medida: str
    ubicacion_nombre: str


# ------------------------------------------------------------
# Catálogos flexibles del Informe Mensual
# ------------------------------------------------------------
class ConceptoReporteBase(BaseModel):
    nombre: str
    seccion: str = "INVENTARIO"
    orden: int = 1
    activo: bool = True

class ConceptoReporteCreate(ConceptoReporteBase):
    pass

class ConceptoReporteUpdate(BaseModel):
    nombre: Optional[str] = None
    seccion: Optional[str] = None
    orden: Optional[int] = None
    activo: Optional[bool] = None

class ConceptoReporteResponse(ConceptoReporteBase):
    id: int

    class Config:
        from_attributes = True


class ValorConceptoMensualBase(BaseModel):
    mes: str
    concepto_id: int
    valor_inicial: Decimal = Decimal("0.00")
    valor_final: Decimal = Decimal("0.00")
    moneda_id: int = 1
    observaciones: Optional[str] = None

class ValorConceptoMensualCreate(ValorConceptoMensualBase):
    pass

class ValorConceptoMensualUpdate(BaseModel):
    valor_inicial: Optional[Decimal] = None
    valor_final: Optional[Decimal] = None
    observaciones: Optional[str] = None

class ValorConceptoMensualResponse(ValorConceptoMensualBase):
    id: int
    concepto: Optional[ConceptoReporteResponse] = None

    class Config:
        from_attributes = True


class MetodoCajaBase(BaseModel):
    nombre: str
    codigo: str
    activo: bool = True
    orden: int = 1
    moneda_id: Optional[int] = None

class MetodoCajaCreate(MetodoCajaBase):
    pass

class MetodoCajaUpdate(BaseModel):
    nombre: Optional[str] = None
    activo: Optional[bool] = None
    orden: Optional[int] = None
    moneda_id: Optional[int] = None

class MetodoCajaResponse(MetodoCajaBase):
    id: int
    moneda_codigo: Optional[str] = None
    moneda_simbolo: Optional[str] = None

    class Config:
        from_attributes = True


class ResponsableResponse(BaseModel):
    """Usuario responsable de haber registrado un movimiento de caja.

    `nombre` es el nombre real (display_name); `nombre_usuario` queda por
    compatibilidad pero la UI debe mostrar `nombre` con fallback.
    """
    id: int
    nombre_usuario: str
    nombre: Optional[str] = None
    email: Optional[str] = None

    class Config:
        from_attributes = True


class MovimientoCajaBase(BaseModel):
    metodo_caja_id: int
    fecha: date
    # Hora del movimiento en el libro (opcional): solo lo ordena, no mueve dinero.
    hora: Optional[time] = None
    tipo: str = Field(..., pattern="^(APERTURA|ENTRADA|SALIDA|AJUSTE)$")
    # monto > 0: la dirección del flujo la expresa el tipo (una SALIDA negativa
    # INGRESABA dinero a la cuenta y permitía drenar caja con un solo request).
    monto: Decimal = Field(..., gt=0)
    moneda_id: int = 1
    # La tasa es interna: para movimientos manuales se resuelve sola con la
    # TRM del día (o 1 si es COP). No se pide en el formulario de caja.
    tasa_cambio: Optional[Decimal] = Field(None, gt=0)
    referencia: Optional[str] = None
    # Persona o entidad de la otra parte: quien entrega (entrada) o recibe
    # (salida). Opcional; no es el usuario que registra.
    persona_entidad: Optional[str] = None
    concepto: Optional[str] = None
    # Solo en SALIDA: clasificación del egreso (G D/C/P/F/I, PRESTAMO o DONACION).
    # Si viene, la salida se registra además como Gasto clasificado.
    clasificacion: Optional[str] = None

class MovimientoCajaCreate(MovimientoCajaBase):
    # Solo en SALIDA clasificada como PRESTAMO:
    #   POR_COBRAR (por defecto) = presté dinero → queda por cobrar.
    #   PAGO_DEUDA = estoy pagando un préstamo que YO debo (no genera deuda).
    tipo_prestamo: Optional[str] = Field(None, pattern="^(POR_COBRAR|PAGO_DEUDA)$")
    # Solo en ENTRADA: cobro de un préstamo. La entrada de caja y el abono al
    # préstamo se crean juntos; el monto de arriba se ignora y se recalcula.
    cobro_prestamo: Optional[CobroPrestamoCreate] = None

class MovimientoCajaUpdate(BaseModel):
    metodo_caja_id: Optional[int] = None
    fecha: Optional[date] = None
    # Hora del movimiento en el libro (opcional). Solo posiciona la fila en el
    # saldo corrido; no mueve dinero. NULL = orden de registro.
    hora: Optional[time] = None
    # Mismas invariantes que el alta: el signo lo da el tipo y el monto siempre
    # es positivo (un monto negativo invertía la contribución al saldo).
    tipo: Optional[str] = Field(None, pattern="^(APERTURA|ENTRADA|SALIDA|AJUSTE)$")
    monto: Optional[Decimal] = Field(None, gt=0)
    persona_entidad: Optional[str] = None
    concepto: Optional[str] = None
    referencia: Optional[str] = None
    # Tipo de gasto (clasificación G D/C/P/F/I) de una SALIDA. Se corrige sobre
    # el Gasto espejo; si la salida no tenía gasto, se le crea uno sin duplicar
    # el movimiento de caja. None/'' = sin clasificar.
    clasificacion: Optional[str] = None

class MovimientoCajaResponse(MovimientoCajaBase):
    id: int
    usuario_id: Optional[int] = None
    monto_en_moneda_base: Optional[Decimal] = None
    transferencia_id: Optional[int] = None
    # Pago de venta que originó el movimiento (para mostrar su comprobante).
    pago_id: Optional[int] = None
    # Solo en transferencias: tasa de conversión usada e interés aplicado a la
    # pata de entrada (en moneda destino; positivo suma, negativo resta).
    tasa_conversion: Optional[Decimal] = None
    interes: Optional[Decimal] = None
    created_at: Optional[datetime] = None
    metodo_caja: Optional[MetodoCajaResponse] = None
    moneda: Optional["MonedaResponse"] = None
    usuario: Optional[ResponsableResponse] = None


# ------------------------------------------------------------
# Transferencias entre cuentas de caja
# ------------------------------------------------------------
class TransferenciaCreate(BaseModel):
    cuenta_origen_id: int
    cuenta_destino_id: int
    monto: Decimal = Field(..., gt=0)
    fecha: Optional[date] = None
    # Moneda en que sale el dinero. Default: la moneda propia de la cuenta
    # origen (o COP si la cuenta no tiene moneda asignada).
    moneda_id: Optional[int] = None
    # Tasa moneda de salida → COP. Opcional: si se omite se usa la TRM
    # registrada a la fecha; si se indica, no puede desviarse más de 50%.
    tasa_cambio: Optional[Decimal] = Field(None, gt=0)
    # Tasa de la operación: unidades de moneda DESTINO por 1 unidad de moneda
    # ORIGEN (ej. 1 USD = 4.000 COP → 4000; 1 COP = 0.00025 USD → 0.00025).
    # Si se omite, se deriva de las TRM registradas (comportamiento anterior).
    tasa_conversion: Optional[Decimal] = Field(None, gt=0)
    # Interés opcional en moneda DESTINO. `interes_signo` decide si se suma o
    # se resta al monto convertido que entra a la cuenta destino.
    interes: Optional[Decimal] = Field(None, ge=0)
    interes_signo: Literal["SUMA", "RESTA"] = "RESTA"
    # Persona o entidad de la otra parte (tercero): banco, prestamista, etc.
    persona_entidad: Optional[str] = None
    referencia: Optional[str] = None
    concepto: Optional[str] = None


class TransferenciaResponse(BaseModel):
    """Una transferencia con sus dos patas (SALIDA en origen, ENTRADA en destino)."""
    transferencia_id: int
    fecha: date
    monto_salida: Decimal
    monto_convertido: Decimal
    monto_entrada: Decimal
    moneda_salida_codigo: str
    moneda_entrada_codigo: str
    tasa_cambio: Decimal
    tasa_conversion: Decimal
    interes: Decimal = Decimal("0.0")
    interes_signo: str = "SUMA"
    persona_entidad: Optional[str] = None
    saldo_disponible_origen: Decimal = Decimal("0.0")
    referencia: Optional[str] = None
    concepto: Optional[str] = None
    pata_salida: MovimientoCajaResponse
    pata_entrada: MovimientoCajaResponse


class TasaTransferenciaResponse(BaseModel):
    """Tasa sugerida para una transferencia entre dos cuentas (destino por origen)."""
    cuenta_origen_id: int
    cuenta_destino_id: int
    moneda_origen_id: int
    moneda_destino_id: int
    monedas_distintas: bool
    tasa_conversion: Decimal
    tasa_origen_cop: Decimal
    tasa_destino_cop: Decimal


class ListTransferenciasResponse(BaseModel):
    transferencias: List[TransferenciaResponse] = []

class ResumenCuentaResponse(BaseModel):
    """Saldo de una cuenta, por moneda (monto en su propia moneda).

    Sin conversión a COP: la tasa cambia a diario y se ingresa manualmente en
    cada operación; consolidar saldos con tasas históricas mezcladas no tiene
    sentido contable.
    """
    metodo_caja: MetodoCajaResponse
    saldo_por_moneda: List["LineaSaldoMoneda"] = []

class LineaSaldoMoneda(BaseModel):
    moneda_id: int
    codigo: str
    simbolo: str
    monto: Decimal = Decimal("0.0")

    class Config:
        from_attributes = True


# ------------------------------------------------------------
# Reporte diario (estado del día)
# ------------------------------------------------------------
class MovimientoDiarioResponse(BaseModel):
    """Un movimiento de caja del día con concepto legible y responsable."""
    id: int
    tipo: str  # APERTURA | ENTRADA | SALIDA | AJUSTE
    moneda_codigo: str
    moneda_simbolo: str
    monto: Decimal = Decimal("0.0")
    monto_cop: Decimal = Decimal("0.0")
    cuenta_nombre: Optional[str] = None
    referencia: Optional[str] = None
    concepto: str
    quien: Optional[str] = None

class LineaMonedaDiaria(BaseModel):
    moneda_id: int
    codigo: str
    simbolo: str
    monto_ingresos: Decimal = Decimal("0.0")
    monto_egresos: Decimal = Decimal("0.0")
    monto_cop: Decimal = Decimal("0.0")

class SaldoCuentaDiaria(BaseModel):
    """Saldo de una cuenta en el día, desglosado por moneda.

    `saldo_inicial/final` van en la moneda nativa (`moneda_codigo`); los
    `*_cop` son solo referencia convertida. Una cuenta puede tener varias
    filas (una por moneda con movimiento).
    """
    metodo_caja_id: int
    cuenta_nombre: str
    moneda_codigo: str = "?"
    moneda_simbolo: str = "?"
    saldo_inicial: Decimal = Decimal("0.0")
    saldo_final: Decimal = Decimal("0.0")
    saldo_inicial_cop: Decimal = Decimal("0.0")
    saldo_final_cop: Decimal = Decimal("0.0")


class MonedaVistaDiaria(BaseModel):
    """Una moneda con movimiento en el día, ofrecida como vista (tab).

    Sin conversión: cada vista muestra su moneda en valor nativo.
    """
    moneda_id: int
    codigo: str
    simbolo: str

class ResumenDiarioResponse(BaseModel):
    fecha: date
    saldo_inicial_cop: Decimal = Decimal("0.0")
    total_ingresos_cop: Decimal = Decimal("0.0")
    total_egresos_cop: Decimal = Decimal("0.0")
    saldo_final_cop: Decimal = Decimal("0.0")
    # Vista en la moneda pedida (?moneda=USD): mismos totales pero SOLO con
    # movimientos de esa moneda, en su valor nativo. Sin conversión ni tasas.
    moneda_vista: str = "COP"
    moneda_vista_simbolo: str = "$"
    saldo_inicial_vista: Decimal = Decimal("0.0")
    total_ingresos_vista: Decimal = Decimal("0.0")
    total_egresos_vista: Decimal = Decimal("0.0")
    saldo_final_vista: Decimal = Decimal("0.0")
    # Monedas con movimiento en el día (tabs de la UI). COP siempre va.
    monedas: List[MonedaVistaDiaria] = []
    movimientos: List[MovimientoDiarioResponse] = []
    por_moneda: List[LineaMonedaDiaria] = []
    saldos_por_cuenta: List[SaldoCuentaDiaria] = []


class DevolucionVentaBase(BaseModel):
    venta_id: int
    detalle_venta_id: Optional[int] = None
    fecha: date
    cantidad: Decimal = Decimal("1.0")
    motivo: Optional[str] = None
    # La devolución no puede superar lo efectivamente cobrado en la venta:
    # una devolución de 999M sobre una venta de 2.7M era aceptada.
    monto_devuelto: Decimal = Field(..., gt=0)
    moneda_id: int = 1
    tasa_cambio: Decimal = Field(Decimal("1.0"), gt=0)

class DevolucionVentaCreate(DevolucionVentaBase):
    pass

class DevolucionVentaUpdate(BaseModel):
    detalle_venta_id: Optional[int] = None
    fecha: Optional[date] = None
    cantidad: Optional[Decimal] = None
    motivo: Optional[str] = None
    monto_devuelto: Optional[Decimal] = None

class DevolucionVentaResponse(DevolucionVentaBase):
    id: int
    monto_en_moneda_base: Optional[Decimal] = None
    created_at: Optional[datetime] = None
    venta: Optional["VentaResponse"] = None

    class Config:
        from_attributes = True


# ------------------------------------------------------------
# Informe Mensual
# ------------------------------------------------------------
class LineaIngresoInforme(BaseModel):
    venta_id: Optional[int] = None
    fecha: date
    cliente: str
    cantidad: Decimal
    producto: str
    costo_unitario: Optional[Decimal] = None
    precio_costo: Optional[Decimal] = None
    porcentaje_ganancia: Optional[Decimal]
    utilidad: Optional[Decimal] = None
    precio_venta: Decimal
    descuento: Decimal
    moneda: str
    # Tasa confirmada de la operación; nunca una estimación de otra fecha.
    tasa_cambio: Optional[Decimal] = None
    precio_venta_en_base: Optional[Decimal] = None
    es_devolucion: bool
    costo_pendiente: Optional[str] = None

class TotalesIngresoInforme(BaseModel):
    precio_costo: Optional[Decimal]
    utilidad: Optional[Decimal]
    precio_venta: Decimal
    precio_venta_en_base: Optional[Decimal]
    descuentos: Decimal

class TotalesPorMonedaInforme(BaseModel):
    """TOTALES de la sección 1 separados por moneda: sumar costos/ventas de
    monedas distintas en una sola cifra mezclaba USD con COP."""
    moneda: str
    precio_costo: Optional[Decimal] = None
    utilidad: Optional[Decimal] = None
    precio_venta: Decimal = Decimal("0.0")
    # Equivalente COP solo para la fila COP (nativo); en monedas extranjeras
    # queda None si no hay TRM confiable.
    precio_venta_en_base: Optional[Decimal] = None
    descuentos: Decimal = Decimal("0.0")

class ControlInternoIngresos(BaseModel):
    lineas: List[LineaIngresoInforme]
    totales: TotalesIngresoInforme
    totales_por_moneda: List[TotalesPorMonedaInforme] = []

class ResumenMoneda(BaseModel):
    """Caja, ventas y cartera en sus monedas registradas, sin consolidar divisas."""
    moneda: str
    ingresos: Decimal = Decimal("0.0")
    egresos: Decimal = Decimal("0.0")
    disponible: Decimal = Decimal("0.0")
    saldo_inicial: Decimal = Decimal("0")
    ajustes: Decimal = Decimal("0")
    traspasos_entrada: Decimal = Decimal("0")
    traspasos_salida: Decimal = Decimal("0")
    vendido: Decimal = Decimal("0")
    cobrado: Decimal = Decimal("0")
    gastos_registrados: Decimal = Decimal("0")
    por_cobrar: Decimal = Decimal("0")
    por_pagar: Decimal = Decimal("0")
    utilidad: Optional[Decimal] = None

class ResumenMes(BaseModel):
    ingresos: Decimal
    egresos: Decimal
    disponible: Decimal
    # Desglose por moneda (cifras nativas, sin conversiones). Es la fuente
    # de verdad; ingresos/egresos/disponible planos quedan por compatibilidad
    # y reflejan solo el renglón COP.
    por_moneda: List[ResumenMoneda] = []

class LineaValorConcepto(BaseModel):
    concepto_id: int
    nombre: str
    valor: Decimal
    # Código de la moneda en que el valor es nativo (inventarios manuales
    # pueden registrarse en moneda distinta de COP).
    moneda: Optional[str] = None

class VentasEstadoResultados(BaseModel):
    contado: Decimal
    credito: Decimal
    extraordinarias: Decimal
    devoluciones: Decimal
    descuentos: Decimal
    total_ventas_netas: Decimal
    cantidad_contado: int = 0
    cantidad_credito: int = 0
    cantidad_tasa_pendiente: int = 0

class ComprasEstadoResultados(BaseModel):
    contado: Decimal
    credito: Decimal
    total_compras_brutas: Decimal
    total_mercancia: Decimal

class LineaGastoInforme(BaseModel):
    tipo_id: int
    nombre: str
    monto: Decimal

class GastosEstadoResultados(BaseModel):
    operativos: List[LineaGastoInforme]
    administrativos: List[LineaGastoInforme]
    financieros: List[LineaGastoInforme]
    impuestos: List[LineaGastoInforme]
    produccion: List[LineaGastoInforme] = []
    total_gastos_operativos: Decimal
    total_gastos_administrativos: Decimal
    total_financieros: Decimal
    total_impuestos: Decimal
    total_gastos_produccion: Decimal = Decimal("0.0")
    total_gastos: Decimal

class EstadoResultados(BaseModel):
    ventas: VentasEstadoResultados
    inventarios_iniciales: List[LineaValorConcepto]
    total_inventarios_iniciales: Decimal
    compras: ComprasEstadoResultados
    inventarios_finales: List[LineaValorConcepto]
    total_inventarios_finales: Decimal
    compras_netas: Optional[Decimal]
    utilidad_bruta: Optional[Decimal]
    gastos: GastosEstadoResultados
    utilidad_periodo: Optional[Decimal]

class EstadoPorMoneda(BaseModel):
    """Estado de resultados desglosado por moneda, todo en cifras nativas
    (sin conversiones): las equivalencias en COP con TRM mezclada descuadran
    el informe cuando las ventas conviven en varias monedas."""
    moneda: str
    ventas: VentasEstadoResultados
    inventarios_iniciales: List[LineaValorConcepto] = []
    total_inventarios_iniciales: Decimal = Decimal("0.0")
    compras: ComprasEstadoResultados
    inventarios_finales: List[LineaValorConcepto] = []
    total_inventarios_finales: Decimal = Decimal("0.0")
    compras_netas: Optional[Decimal] = None
    utilidad_bruta: Optional[Decimal] = None
    gastos: GastosEstadoResultados
    utilidad_periodo: Optional[Decimal] = None
    costos_pendientes: int = 0
    corte_registrado: bool = False

class PendientePagoLinea(BaseModel):
    pedido_id: int
    venta_id: Optional[int] = None
    cliente_id: int
    fecha: date
    cliente: str
    producto: str
    estado_pedido: str
    estado_venta: Optional[str] = None
    moneda: str
    total_en_base: Optional[Decimal]
    pagado_en_base: Optional[Decimal]
    saldo_en_base: Optional[Decimal]
    # Saldo en la moneda nativa del pedido/venta (sin conversión). Es la
    # cifra confiable; *_en_base es solo referencia COP.
    total_en_moneda: Optional[Decimal] = None
    pagado_en_moneda: Optional[Decimal] = None
    descontado_en_moneda: Decimal = Decimal("0")
    saldo_en_moneda: Optional[Decimal] = None

class SaldoPorMoneda(BaseModel):
    moneda: str
    saldo: Decimal = Decimal("0.0")

class PendientesDePagoInforme(BaseModel):
    lineas: List[PendientePagoLinea]
    total_pendiente: Decimal
    total_pendiente_por_moneda: List[SaldoPorMoneda] = []

class LineaSaldoCajaInforme(BaseModel):
    """Saldo de una cuenta de caja al cierre, en su moneda nativa."""
    metodo_caja_id: int
    nombre: str
    moneda: str
    saldo: Decimal = Decimal("0.0")
    saldo_inicial: Decimal = Decimal("0")
    entradas: Decimal = Decimal("0")
    salidas: Decimal = Decimal("0")
    ajustes: Decimal = Decimal("0")
    traspasos_entrada: Decimal = Decimal("0")
    traspasos_salida: Decimal = Decimal("0")


class DetalleGastoMensual(BaseModel):
    id: int
    fecha: date
    descripcion: str
    tipo: str
    monto: Decimal


class GrupoGastosMensual(BaseModel):
    moneda: str
    nombre: str
    destino: Literal["NEGOCIO", "INVENTARIO", "PRODUCCION", "OTROS"]
    total: Decimal
    detalles: List[DetalleGastoMensual]


class CuentaPorPagarMensual(BaseModel):
    id: int
    proveedor: str
    fecha: date
    descripcion: Optional[str] = None
    moneda: str
    total: Decimal
    pagado: Decimal
    saldo: Decimal


class ComparacionMensual(BaseModel):
    mes: str
    por_moneda: List[ResumenMoneda]

class InformeMensualResponse(BaseModel):
    mes: str
    desde: date
    hasta: date
    en_curso: bool
    control_interno_ingresos: ControlInternoIngresos
    resumen: ResumenMes
    estado_resultados: EstadoResultados
    pendientes_de_pago: PendientesDePagoInforme
    # Saldos de caja al cierre por cuenta, en la moneda de la cuenta. Antes se
    # mezclaban con los inventarios finales fabricando utilidad ficticia y se
    # consolidaban en COP con tasas históricas mezcladas.
    saldos_caja: List[LineaSaldoCajaInforme] = []
    # Desglose completo del estado de resultados por moneda (nativo).
    estado_resultados_por_moneda: List[EstadoPorMoneda] = []
    # Cierre de inventario de reventa/plásticos al corte, valorizado a costo y
    # venta en la moneda nativa de cada producto. Es informativo: NO altera el
    # corte manual de inventario que alimenta la utilidad bruta.
    cierre_inventario: Optional[CierreInventarioResponse] = None
    gastos_por_clasificacion: List[GrupoGastosMensual] = []
    cuentas_por_pagar: List[CuentaPorPagarMensual] = []
    comparacion: Optional[ComparacionMensual] = None


# ------------------------------------------------------------
# Importación del libro de caja (texto pegado)
# ------------------------------------------------------------
class LibroCajaFila(BaseModel):
    linea: int
    fecha: date
    tipo: str = ""
    concepto: str = ""
    ingreso: Decimal = Decimal("0.0")
    egreso: Decimal = Decimal("0.0")
    saldo: Decimal = Decimal("0.0")
    clasificacion: Optional[str] = None
    codigo: Optional[str] = None
    es_saldo_inicial: bool = False
    duplicado_de: Optional[str] = None
    advertencias: List[str] = []


class LibroCajaOmitida(BaseModel):
    linea: int
    texto: str
    motivo: str


class LibroCajaRequest(BaseModel):
    texto: str = Field(..., min_length=1)
    metodo_caja_id: int


class LibroCajaImportarRequest(LibroCajaRequest):
    cuadrar_saldo_inicial: bool = False
    permitir_saldo_distinto: bool = False
    omitir_duplicados: bool = True

    class Config:
        extra = "forbid"


class LibroCajaResumen(BaseModel):
    periodo: str
    cuenta_id: int
    cuenta_nombre: str
    filas: int
    movimientos: int
    gastos: int
    duplicados: int = 0
    omitidos: int = 0
    saldo_inicial: Optional[Decimal] = None
    saldo_final: Optional[Decimal] = None
    total_ingresos: Decimal = Decimal("0.0")
    total_egresos: Decimal = Decimal("0.0")
    saldo_previo_cuenta: Optional[Decimal] = None
    diferencia_saldo_inicial: Optional[Decimal] = None
    ya_importado: bool = False
    advertencias: List[str] = []
    errores: List[str] = []
    omitidas: List[LibroCajaOmitida] = []
    filas_detalle: List[LibroCajaFila] = []


class LibroCajaDeshacerResponse(BaseModel):
    periodo: str
    cuenta_nombre: str
    gastos_borrados: int
    movimientos_borrados: int


class LibroCajaVistaFila(BaseModel):
    id: int
    fecha: date
    # Hora del movimiento en el libro (NULL = se ordena por registro).
    hora: Optional[time] = None
    tipo: str = ""
    tipo_movimiento: str = "ENTRADA"
    concepto: str = ""
    ingreso: Decimal = Decimal("0.0")
    egreso: Decimal = Decimal("0.0")
    saldo: Decimal = Decimal("0.0")
    clasificacion: Optional[str] = None
    origen: str = "MANUAL"
    referencia: Optional[str] = None
    persona_entidad: Optional[str] = None
    # Pago de venta que originó la fila (para consultar su comprobante).
    pago_id: Optional[int] = None
    # Quién digitó/importó el movimiento y cuándo (hora Venezuela).
    usuario_id: Optional[int] = None
    usuario_nombre: Optional[str] = None
    created_at: Optional[datetime] = None


class LibroCajaVistaClasificacion(BaseModel):
    clasificacion: str
    label: str
    count: int
    total: Decimal = Decimal("0.0")


class LibroCajaVistaResponse(BaseModel):
    cuenta_id: int
    cuenta_nombre: str
    moneda_codigo: str = "COP"
    fecha_desde: date
    fecha_hasta: date
    saldo_inicial: Decimal = Decimal("0.0")
    total_ingresos: Decimal = Decimal("0.0")
    total_egresos: Decimal = Decimal("0.0")
    saldo_final: Decimal = Decimal("0.0")
    filas: List[LibroCajaVistaFila] = []
    clasificaciones: List[LibroCajaVistaClasificacion] = []


# Rebuilds para referencias circulares
from app.modules.catalogos.schemas import MonedaResponse  # noqa: E402
from app.modules.sales.schemas import VentaResponse  # noqa: E402
MovimientoCajaResponse.model_rebuild()
ResumenCuentaResponse.model_rebuild()
DevolucionVentaResponse.model_rebuild()
