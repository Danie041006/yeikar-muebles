import api from './api';
import type { CierreInventarioResponse } from './inventarioService';

export interface PnLDetail {
  moneda: string;
  ingresos: number;
  gastos: number | null;
  balance: number | null;
  ingresos_cop?: number | null;
  gastos_cop?: number | null;
  balance_cop?: number | null;
}

export interface PnLResponse {
  mes: string;
  detalles: PnLDetail[];
}

export interface RentabilidadProductoResponse {
  producto_id: number;
  producto_nombre: string;
  cantidad_vendida: number;
  precio_promedio_venta: number;
  costo_promedio_produccion: number;
  margen_promedio: number;
  moneda: string;
}

export interface ReportAlertaStockResponse {
  material_id: number;
  material_nombre: string;
  cantidad_actual: number;
  umbral: number;
  unidad_medida: string;
  ubicacion_nombre: string;
}

// ---------------- Estado del día (reporte diario) ----------------
export interface MovimientoDiario {
  id: number;
  tipo: string; // APERTURA | ENTRADA | SALIDA | AJUSTE | EGRESO
  moneda_codigo: string;
  moneda_simbolo: string;
  monto: number;
  monto_cop: number;
  cuenta_nombre?: string | null;
  referencia?: string | null;
  concepto: string;
  quien?: string | null;
}

export interface LineaMonedaDiaria {
  moneda_id: number;
  codigo: string;
  simbolo: string;
  monto_ingresos: number;
  monto_egresos: number;
  monto_cop: number;
}

export interface SaldoCuentaDiaria {
  metodo_caja_id: number;
  cuenta_nombre: string;
  moneda_codigo: string;
  moneda_simbolo: string;
  saldo_inicial: number;
  saldo_final: number;
  saldo_inicial_cop: number;
  saldo_final_cop: number;
}

export interface MonedaVistaDiaria {
  moneda_id: number;
  codigo: string;
  simbolo: string;
}

export interface ResumenDiario {
  fecha: string;
  saldo_inicial_cop: number;
  total_ingresos_cop: number;
  total_egresos_cop: number;
  saldo_final_cop: number;
  // Vista filtrada a esta moneda, todo en valor nativo (sin conversión).
  moneda_vista: string;
  moneda_vista_simbolo: string;
  saldo_inicial_vista: number;
  total_ingresos_vista: number;
  total_egresos_vista: number;
  saldo_final_vista: number;
  monedas: MonedaVistaDiaria[];
  movimientos: MovimientoDiario[];
  por_moneda: LineaMonedaDiaria[];
  saldos_por_cuenta: SaldoCuentaDiaria[];
}

export const reportesService = {
  getPnL: async (mes: string): Promise<PnLResponse> => {
    const response = await api.get<PnLResponse>('/reports/pnl', {
      params: { mes },
    });
    return response.data;
  },

  getRentabilidad: async (): Promise<RentabilidadProductoResponse[]> => {
    const response = await api.get<RentabilidadProductoResponse[]>('/reports/rentabilidad-producto');
    return response.data;
  },

  getAlertasStock: async (umbral: number = 5.0): Promise<ReportAlertaStockResponse[]> => {
    const response = await api.get<ReportAlertaStockResponse[]>('/reports/alertas-stock', {
      params: { umbral },
    });
    return response.data;
  },

  // ---------------- Informe Mensual ----------------
  getInformeMensual: async (mes: string): Promise<InformeMensualResponse> => {
    const response = await api.get<InformeMensualResponse>('/reports/informe-mensual', { params: { mes } });
    return response.data;
  },

  // ---------------- Estado del día ----------------
  getResumenDiario: async (fecha?: string, moneda?: string): Promise<ResumenDiario> => {
    const params: Record<string, string> = {};
    if (fecha) params.fecha = fecha;
    if (moneda) params.moneda = moneda;
    const response = await api.get<ResumenDiario>('/reports/diario', { params });
    return response.data;
  },

  // Conceptos (líneas de inventario configurables)
  getConceptos: async (seccion?: string): Promise<ConceptoReporte[]> => {
    const response = await api.get<ConceptoReporte[]>('/reports/conceptos', { params: { seccion } });
    return response.data;
  },
  crearConcepto: async (data: { nombre: string; seccion?: string; orden?: number }): Promise<ConceptoReporte> => {
    const response = await api.post<ConceptoReporte>('/reports/conceptos', data);
    return response.data;
  },
  actualizarConcepto: async (id: number, data: Partial<ConceptoReporte>): Promise<ConceptoReporte> => {
    const response = await api.put<ConceptoReporte>(`/reports/conceptos/${id}`, data);
    return response.data;
  },
  eliminarConcepto: async (id: number): Promise<void> => {
    await api.delete(`/reports/conceptos/${id}`);
  },

  // Valores mensuales (corte de inventario)
  getValoresMensuales: async (mes: string): Promise<ValorConceptoMensual[]> => {
    const response = await api.get<ValorConceptoMensual[]>('/reports/valores-mensuales', { params: { mes } });
    return response.data;
  },
  guardarValoresMensuales: async (mes: string, valores: ValorConceptoMensual[]): Promise<ValorConceptoMensual[]> => {
    const response = await api.put<ValorConceptoMensual[]>(`/reports/valores-mensuales/${mes}`, valores);
    return response.data;
  },

  // Métodos de caja
  getMetodosCaja: async (): Promise<MetodoCaja[]> => {
    const response = await api.get<MetodoCaja[]>('/reports/metodos-caja');
    return response.data;
  },
  crearMetodoCaja: async (data: { nombre: string; codigo: string }): Promise<MetodoCaja> => {
    const response = await api.post<MetodoCaja>('/reports/metodos-caja', data);
    return response.data;
  },

  // Movimientos de caja
  getMovimientosCaja: async (params?: { metodo_caja_id?: number; fecha_desde?: string; fecha_hasta?: string }): Promise<MovimientoCaja[]> => {
    const response = await api.get<MovimientoCaja[]>('/reports/movimientos-caja', { params });
    return response.data;
  },
  crearMovimientoCaja: async (data: {
    metodo_caja_id: number;
    fecha: string;
    tipo: 'APERTURA' | 'ENTRADA' | 'SALIDA' | 'AJUSTE';
    monto: number;
    moneda_id: number;
    tasa_cambio?: number;
    referencia?: string;
    persona_entidad?: string;
    concepto?: string;
  }): Promise<MovimientoCaja> => {
    const response = await api.post<MovimientoCaja>('/reports/movimientos-caja', data);
    return response.data;
  },
  eliminarMovimientoCaja: async (id: number): Promise<void> => {
    await api.delete(`/reports/movimientos-caja/${id}`);
  },

  // Devoluciones de venta
  getDevoluciones: async (params?: { fecha_desde?: string; fecha_hasta?: string }): Promise<DevolucionVenta[]> => {
    const response = await api.get<DevolucionVenta[]>('/reports/devoluciones', { params });
    return response.data;
  },
  crearDevolucion: async (data: {
    venta_id: number;
    detalle_venta_id?: number;
    fecha: string;
    cantidad?: number;
    motivo?: string;
    monto_devuelto: number;
    moneda_id: number;
    tasa_cambio?: number;
  }): Promise<DevolucionVenta> => {
    const response = await api.post<DevolucionVenta>('/reports/devoluciones', data);
    return response.data;
  },
  eliminarDevolucion: async (id: number): Promise<void> => {
    await api.delete(`/reports/devoluciones/${id}`);
  },
};

// ---------------- Tipos ----------------
export interface LineaIngresoInforme {
  venta_id: number | null;
  fecha: string;
  cliente: string;
  cantidad: number;
  producto: string;
  costo_unitario: number;
  precio_costo: number | null;
  porcentaje_ganancia: number | null;
  utilidad: number | null;
  precio_venta: number;
  descuento: number;
  moneda: string;
  // TRM de referencia (moneda → COP). null cuando no hay tasa confiable:
  // no se fabrica el equivalente 1 USD = 1 COP.
  tasa_cambio: number | null;
  precio_venta_en_base: number | null;
  es_devolucion: boolean;
  costo_pendiente: string | null;
}

export interface TotalesIngresoInforme {
  precio_costo: number | null;
  utilidad: number | null;
  precio_venta: number;
  precio_venta_en_base: number | null;
  descuentos: number;
}

export interface TotalesPorMonedaInforme {
  moneda: string;
  precio_costo: number | null;
  utilidad: number | null;
  precio_venta: number;
  precio_venta_en_base: number | null;
  descuentos: number;
}

export interface ControlInternoIngresos {
  lineas: LineaIngresoInforme[];
  totales: TotalesIngresoInforme;
  totales_por_moneda?: TotalesPorMonedaInforme[];
}

export interface ResumenMoneda {
  moneda: string;
  ingresos: number;
  egresos: number;
  disponible: number;
  saldo_inicial: number;
  ajustes: number;
  traspasos_entrada: number;
  traspasos_salida: number;
  vendido: number;
  cobrado: number;
  gastos_registrados: number;
  por_cobrar: number;
  por_pagar: number;
  utilidad: number | null;
}

export interface ResumenMes {
  ingresos: number;
  egresos: number;
  disponible: number;
  por_moneda: ResumenMoneda[];
}

export interface LineaValorConcepto {
  concepto_id: number;
  nombre: string;
  valor: number;
  moneda?: string | null;
}

export interface VentasEstadoResultados {
  contado: number;
  credito: number;
  extraordinarias: number;
  devoluciones: number;
  descuentos: number;
  total_ventas_netas: number;
  cantidad_contado: number;
  cantidad_credito: number;
  cantidad_tasa_pendiente: number;
}

export interface ComprasEstadoResultados {
  contado: number;
  credito: number;
  total_compras_brutas: number;
  total_mercancia: number;
}

export interface LineaGastoInforme {
  tipo_id: number;
  nombre: string;
  monto: number;
}

export interface GastosEstadoResultados {
  operativos: LineaGastoInforme[];
  administrativos: LineaGastoInforme[];
  financieros: LineaGastoInforme[];
  impuestos: LineaGastoInforme[];
  produccion?: LineaGastoInforme[];
  total_gastos_operativos: number;
  total_gastos_administrativos: number;
  total_financieros: number;
  total_impuestos: number;
  total_gastos_produccion?: number;
  total_gastos: number;
}

export interface EstadoResultados {
  ventas: VentasEstadoResultados;
  inventarios_iniciales: LineaValorConcepto[];
  total_inventarios_iniciales: number;
  compras: ComprasEstadoResultados;
  inventarios_finales: LineaValorConcepto[];
  total_inventarios_finales: number;
  compras_netas: number | null;
  utilidad_bruta: number | null;
  gastos: GastosEstadoResultados;
  utilidad_periodo: number | null;
}

export interface EstadoPorMoneda extends EstadoResultados {
  moneda: string;
  costos_pendientes: number;
  corte_registrado: boolean;
}

export interface SaldoPorMoneda {
  moneda: string;
  saldo: number;
}

export interface LineaSaldoCajaInforme {
  metodo_caja_id: number;
  nombre: string;
  moneda: string;
  saldo: number;
  saldo_inicial: number;
  entradas: number;
  salidas: number;
  ajustes: number;
  traspasos_entrada: number;
  traspasos_salida: number;
}

export interface GrupoGastosMensual {
  moneda: string;
  nombre: string;
  destino: 'NEGOCIO' | 'INVENTARIO' | 'PRODUCCION' | 'OTROS';
  total: number;
  detalles: { id: number; fecha: string; descripcion: string; tipo: string; monto: number }[];
}

export interface CuentaPorPagarMensual {
  id: number;
  proveedor: string;
  fecha: string;
  descripcion: string | null;
  moneda: string;
  total: number;
  pagado: number;
  saldo: number;
}

export interface InformeMensualResponse {
  mes: string;
  desde: string;
  hasta: string;
  en_curso: boolean;
  control_interno_ingresos: ControlInternoIngresos;
  resumen: ResumenMes;
  estado_resultados: EstadoResultados;
  pendientes_de_pago: PendientesDePagoInforme;
  saldos_caja: LineaSaldoCajaInforme[];
  estado_resultados_por_moneda: EstadoPorMoneda[];
  cierre_inventario?: CierreInventarioResponse | null;
  gastos_por_clasificacion: GrupoGastosMensual[];
  cuentas_por_pagar: CuentaPorPagarMensual[];
  comparacion: { mes: string; por_moneda: ResumenMoneda[] } | null;
}

export interface PendientePagoLinea {
  pedido_id: number;
  venta_id: number | null;
  cliente_id: number;
  fecha: string;
  cliente: string;
  producto: string;
  estado_pedido: string;
  estado_venta: string | null;
  moneda: string;
  total_en_base: number | null;
  pagado_en_base: number | null;
  saldo_en_base: number | null;
  total_en_moneda?: number | null;
  pagado_en_moneda?: number | null;
  descontado_en_moneda: number;
  saldo_en_moneda?: number | null;
}

export interface PendientesDePagoInforme {
  lineas: PendientePagoLinea[];
  total_pendiente: number;
  total_pendiente_por_moneda?: SaldoPorMoneda[];
}

export interface ConceptoReporte {
  id: number;
  nombre: string;
  seccion: string;
  orden: number;
  activo: boolean;
}

export interface ValorConceptoMensual {
  id?: number;
  mes: string;
  concepto_id: number;
  valor_inicial: number;
  valor_final: number;
  moneda_id: number;
  observaciones?: string | null;
  concepto?: ConceptoReporte | null;
}

export interface MetodoCaja {
  id: number;
  nombre: string;
  codigo: string;
  activo: boolean;
  orden: number;
  moneda_id?: number | null;
}

export interface MovimientoCaja {
  id: number;
  metodo_caja_id: number;
  fecha: string;
  tipo: 'APERTURA' | 'ENTRADA' | 'SALIDA' | 'AJUSTE';
  monto: number;
  moneda_id: number;
  tasa_cambio: number;
  monto_en_moneda_base: number;
  referencia?: string | null;
  persona_entidad?: string | null;
  concepto?: string | null;
  metodo_caja?: MetodoCaja | null;
  moneda?: { codigo: string } | null;
  usuario?: { nombre?: string | null; nombre_usuario?: string } | null;
}

export interface DevolucionVenta {
  id: number;
  venta_id: number;
  detalle_venta_id?: number | null;
  fecha: string;
  cantidad: number;
  motivo?: string | null;
  monto_devuelto: number;
  moneda_id: number;
  tasa_cambio: number;
  monto_en_moneda_base?: number | null;
  moneda?: { codigo: string } | null;
  venta?: {
    id: number;
    total: number;
    cliente?: { nombre: string } | null;
  } | null;
}
