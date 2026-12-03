import api from './api';
import type { AdjuntoInfo } from './adjuntosService';

export interface MetodoCaja {
  id: number;
  nombre: string;
  codigo: string;
  activo: boolean;
  orden: number;
  moneda_id?: number | null;
  moneda_codigo?: string | null;
  moneda_simbolo?: string | null;
}

export interface Responsable {
  id: number;
  nombre_usuario: string;
  nombre?: string | null;
  email?: string | null;
}

export interface MovimientoCaja {
  id: number;
  metodo_caja_id: number;
  usuario_id?: number | null;
  fecha: string;
  /** Hora del movimiento en el libro (opcional): solo ordena la fila. */
  hora?: string | null;
  tipo: 'APERTURA' | 'ENTRADA' | 'SALIDA' | 'AJUSTE';
  monto: number;
  moneda_id: number;
  tasa_cambio: number;
  monto_en_moneda_base: number;
  transferencia_id?: number | null;
  tasa_conversion?: number | null;
  interes?: number | null;
  pago_id?: number | null;
  referencia?: string | null;
  persona_entidad?: string | null;
  concepto?: string | null;
  /** Clasificación del Gasto espejo (G D/C/P/F/I...), si la salida la tiene. */
  clasificacion?: string | null;
  created_at?: string | null;
  metodo_caja?: MetodoCaja | null;
  moneda?: { id: number; codigo: string; simbolo: string } | null;
  usuario?: Responsable | null;
}

export interface LineaSaldoMoneda {
  moneda_id: number;
  codigo: string;
  simbolo: string;
  monto: number;
}

export interface ResumenCuenta {
  metodo_caja: MetodoCaja;
  saldo_por_moneda: LineaSaldoMoneda[];
}

export interface Moneda {
  id: number;
  codigo: string;
  nombre: string;
  simbolo: string;
  activo?: boolean;
}

export interface MovimientoCreate {
  metodo_caja_id: number;
  fecha: string;
  /** Hora del movimiento en el libro (opcional): solo ordena la fila. */
  hora?: string | null;
  tipo: 'APERTURA' | 'ENTRADA' | 'SALIDA' | 'AJUSTE';
  monto: number;
  moneda_id: number;
  tasa_cambio?: number;
  referencia?: string | null;
  persona_entidad?: string | null;
  concepto?: string | null;
  // Solo en SALIDA: clasificación del egreso (G D/C/P/F/I o Préstamo).
  // Si viene, la salida se registra también como Gasto clasificado.
  clasificacion?: string | null;
  // Solo en SALIDA clasificada PRESTAMO:
  //   POR_COBRAR = presté dinero (queda por cobrar a nombre de la persona).
  //   PAGO_DEUDA = estoy pagando un préstamo que YO debo.
  tipo_prestamo?: 'POR_COBRAR' | 'PAGO_DEUDA';
  // Solo en ENTRADA: cobro de un préstamo (crea la entrada y el abono juntos).
  cobro_prestamo?: CobroPrestamoPayload;
}

export interface CobroPrestamoPayload {
  persona_nombre: string;
  /** Moneda del préstamo (el monto va en esta moneda). */
  moneda_id: number;
  monto: number;
  /** 1 [moneda del préstamo] = X [moneda de la cuenta]. Solo si difieren. */
  tasa_conversion?: number | null;
}

export interface PagoPrestamo {
  id: number;
  prestamo_id: number;
  fecha: string;
  monto: number;
  metodo_caja_id: number;
  metodo_caja_nombre?: string | null;
  moneda_cuenta_id: number;
  moneda_cuenta_codigo?: string | null;
  tasa_conversion: number;
  monto_en_moneda_cuenta: number;
  monto_en_moneda_base: number;
  movimiento_caja_id?: number | null;
  creador_nombre?: string | null;
  created_at?: string | null;
}

export interface Prestamo {
  id: number;
  persona_nombre: string;
  fecha: string;
  moneda_id: number;
  monto: number;
  tasa_cambio: number;
  monto_en_moneda_base: number;
  monto_abonado: number;
  saldo: number;
  estado: 'PENDIENTE' | 'PAGADO';
  metodo_caja_id?: number | null;
  movimiento_caja_id?: number | null;
  observaciones?: string | null;
  creador_nombre?: string | null;
  moneda?: Moneda | null;
  pagos: PagoPrestamo[];
}

export interface PendientePrestamo {
  persona_nombre: string;
  moneda_id: number;
  moneda_codigo: string;
  moneda_simbolo?: string | null;
  saldo: number;
  prestamos: number;
  ultima_fecha?: string | null;
}

export interface TotalPrestamosMoneda {
  moneda_id: number;
  moneda_codigo: string;
  moneda_simbolo?: string | null;
  total_prestado: number;
  total_cobrado: number;
  saldo: number;
}

export interface ResumenPrestamos {
  personas_con_saldo: number;
  por_moneda: TotalPrestamosMoneda[];
  por_persona: PendientePrestamo[];
}

export interface TransferenciaPayload {
  cuenta_origen_id: number;
  cuenta_destino_id: number;
  monto: number;
  fecha?: string;
  moneda_id?: number | null;
  // Tasa moneda salida → COP (se conserva por compatibilidad; la UI usa
  // `tasa_conversion`).
  tasa_cambio?: number | null;
  // Unidades de moneda DESTINO por 1 unidad de moneda ORIGEN.
  tasa_conversion?: number | null;
  // Interés en moneda DESTINO; el signo decide si suma o resta.
  interes?: number | null;
  interes_signo?: 'SUMA' | 'RESTA';
  persona_entidad?: string | null;
  referencia?: string | null;
  concepto?: string | null;
}

export interface TasaTransferencia {
  cuenta_origen_id: number;
  cuenta_destino_id: number;
  moneda_origen_id: number;
  moneda_destino_id: number;
  monedas_distintas: boolean;
  tasa_conversion: number;
  tasa_origen_cop: number;
  tasa_destino_cop: number;
}

export interface Transferencia {
  transferencia_id: number;
  fecha: string;
  monto_salida: number;
  monto_convertido: number;
  monto_entrada: number;
  moneda_salida_codigo: string;
  moneda_entrada_codigo: string;
  tasa_cambio: number;
  tasa_conversion: number;
  interes: number;
  interes_signo: 'SUMA' | 'RESTA';
  persona_entidad?: string | null;
  saldo_disponible_origen: number;
  referencia?: string | null;
  concepto?: string | null;
  pata_salida: MovimientoCaja;
  pata_entrada: MovimientoCaja;
}

// ── Importación del libro de caja (texto pegado) ─────────────────────────
export interface LibroCajaFila {
  linea: number;
  fecha: string;
  tipo: string;
  concepto: string;
  ingreso: string | number;
  egreso: string | number;
  saldo: string | number;
  clasificacion?: string | null;
  codigo?: string | null;
  es_saldo_inicial: boolean;
  duplicado_de?: string | null;
  advertencias: string[];
}

export interface LibroCajaOmitida {
  linea: number;
  texto: string;
  motivo: string;
}

export interface LibroCajaResumen {
  periodo: string;
  cuenta_id: number;
  cuenta_nombre: string;
  filas: number;
  movimientos: number;
  gastos: number;
  duplicados: number;
  omitidos: number;
  saldo_inicial?: string | number | null;
  saldo_final?: string | number | null;
  total_ingresos: string | number;
  total_egresos: string | number;
  saldo_previo_cuenta?: string | number | null;
  diferencia_saldo_inicial?: string | number | null;
  ya_importado: boolean;
  advertencias: string[];
  errores: string[];
  omitidas: LibroCajaOmitida[];
  filas_detalle: LibroCajaFila[];
}

export interface LibroCajaImportarPayload {
  texto: string;
  metodo_caja_id: number;
  cuadrar_saldo_inicial?: boolean;
  permitir_saldo_distinto?: boolean;
  omitir_duplicados?: boolean;
}

export interface LibroCajaDeshacerResponse {
  periodo: string;
  cuenta_nombre: string;
  gastos_borrados: number;
  movimientos_borrados: number;
}

export interface LibroCajaVistaFila {
  id: number;
  fecha: string;
  /** Hora del movimiento en el libro (NULL = se ordena por registro). */
  hora?: string | null;
  tipo: string;
  tipo_movimiento: 'APERTURA' | 'ENTRADA' | 'SALIDA' | 'AJUSTE';
  concepto: string;
  ingreso: string | number;
  egreso: string | number;
  saldo: string | number;
  clasificacion?: string | null;
  origen: string;
  referencia?: string | null;
  persona_entidad?: string | null;
  /** Pago de venta que originó la fila (para ver su comprobante). */
  pago_id?: number | null;
  /** Quién registró/importó el movimiento. */
  usuario_id?: number | null;
  usuario_nombre?: string | null;
  /** Momento del registro (hora Venezuela). */
  created_at?: string | null;
}

export interface LibroCajaVistaClasificacion {
  clasificacion: string;
  label: string;
  count: number;
  total: string | number;
}

export interface LibroCajaVista {
  cuenta_id: number;
  cuenta_nombre: string;
  moneda_codigo: string;
  fecha_desde: string;
  fecha_hasta: string;
  saldo_inicial: string | number;
  total_ingresos: string | number;
  total_egresos: string | number;
  saldo_final: string | number;
  filas: LibroCajaVistaFila[];
  clasificaciones: LibroCajaVistaClasificacion[];
}

export const cuentasService = {
  getMonedas: async (): Promise<Moneda[]> => {
    const res = await api.get<Moneda[]>('/catalogos/moneda/');
    return res.data;
  },

  // Transferencias entre cuentas (dos patas: SALIDA en origen + ENTRADA en destino)
  transferir: async (data: TransferenciaPayload): Promise<Transferencia> => {
    const res = await api.post<Transferencia>('/cuenta/transferencia', data);
    return res.data;
  },
  getTasaTransferencia: async (params: {
    cuenta_origen_id: number;
    cuenta_destino_id: number;
    fecha?: string;
  }): Promise<TasaTransferencia> => {
    const res = await api.get<TasaTransferencia>('/cuenta/tasa-transferencia', { params });
    return res.data;
  },
  getTransferencias: async (params?: { fecha_desde?: string; fecha_hasta?: string }): Promise<Transferencia[]> => {
    const res = await api.get<Transferencia[]>('/cuenta/transferencias', { params });
    return res.data;
  },

  // Catálogo mínimo de cuentas (nombre y moneda) para formularios operativos:
  // inventario, gastos, compras y nómina. No trae saldos ni movimientos.
  getOperativas: async (): Promise<MetodoCaja[]> => {
    const res = await api.get<MetodoCaja[]>('/cuenta/operativas');
    return res.data;
  },

  // Resumen de cuentas con saldo por moneda y en COP
  getResumen: async (): Promise<ResumenCuenta[]> => {
    const res = await api.get<ResumenCuenta[]>('/cuenta/resumen');
    return res.data;
  },

  // CRUD de cuentas (medios de pago)
  crearCuenta: async (data: { nombre: string; codigo: string; orden?: number; moneda_id?: number | null }): Promise<MetodoCaja> => {
    const res = await api.post<MetodoCaja>('/cuenta/', data);
    return res.data;
  },
  actualizarCuenta: async (id: number, data: Partial<MetodoCaja>): Promise<MetodoCaja> => {
    const res = await api.put<MetodoCaja>(`/cuenta/${id}`, data);
    return res.data;
  },
  eliminarCuenta: async (id: number): Promise<void> => {
    await api.delete(`/cuenta/${id}`);
  },

  // Movimientos
  getMovimientos: async (params?: { metodo_caja_id?: number; fecha_desde?: string; fecha_hasta?: string }): Promise<MovimientoCaja[]> => {
    const res = await api.get<MovimientoCaja[]>('/cuenta/movimientos', { params });
    return res.data;
  },
  /** Comprobantes del pago de venta que originó un movimiento de caja. */
  getComprobantesMovimiento: async (movimientoId: number): Promise<AdjuntoInfo[]> => {
    const res = await api.get<AdjuntoInfo[]>(`/cuenta/movimiento/${movimientoId}/comprobantes`);
    return res.data;
  },
  crearMovimiento: async (metodoId: number, data: Omit<MovimientoCreate, 'metodo_caja_id'>): Promise<MovimientoCaja> => {
    const res = await api.post<MovimientoCaja>(`/cuenta/${metodoId}/movimiento`, { ...data, metodo_caja_id: metodoId });
    return res.data;
  },
  actualizarMovimiento: async (id: number, data: Partial<MovimientoCreate>): Promise<MovimientoCaja> => {
    const res = await api.put<MovimientoCaja>(`/cuenta/movimiento/${id}`, data);
    return res.data;
  },
  eliminarMovimiento: async (id: number): Promise<void> => {
    await api.delete(`/cuenta/movimiento/${id}`);
  },

  // Libro de caja: pegar el mes, revisar y confirmar.
  previsualizarLibro: async (data: { texto: string; metodo_caja_id: number }): Promise<LibroCajaResumen> => {
    const res = await api.post<LibroCajaResumen>('/cuenta/libro/preview', data);
    return res.data;
  },
  importarLibro: async (data: LibroCajaImportarPayload): Promise<LibroCajaResumen> => {
    const res = await api.post<LibroCajaResumen>('/cuenta/libro/importar', data);
    return res.data;
  },
  deshacerLibro: async (periodo: string, metodoCajaId: number): Promise<LibroCajaDeshacerResponse> => {
    const res = await api.delete<LibroCajaDeshacerResponse>(`/cuenta/libro/${periodo}`, {
      params: { metodo_caja_id: metodoCajaId },
    });
    return res.data;
  },
  getLibro: async (params: {
    metodo_caja_id: number;
    fecha_desde?: string;
    fecha_hasta?: string;
    moneda?: string;
  }): Promise<LibroCajaVista> => {
    const res = await api.get<LibroCajaVista>('/cuenta/libro', { params });
    return res.data;
  },

  // Préstamos por cobrar: nacen de una salida PRESTAMO y se cobran desde una
  // entrada "Cobro de préstamo" (el abono y la entrada son una sola operación).
  getPrestamos: async (params?: {
    estado?: string;
    persona?: string;
    fecha_desde?: string;
    fecha_hasta?: string;
  }): Promise<Prestamo[]> => {
    const res = await api.get<Prestamo[]>('/prestamo/', { params });
    return res.data;
  },
  getPrestamosPendientes: async (): Promise<PendientePrestamo[]> => {
    const res = await api.get<PendientePrestamo[]>('/prestamo/pendientes');
    return res.data;
  },
  getPrestamosResumen: async (): Promise<ResumenPrestamos> => {
    const res = await api.get<ResumenPrestamos>('/prestamo/resumen');
    return res.data;
  },
};
