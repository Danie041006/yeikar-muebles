import api from './api';

export interface InventarioItem {
  id: number;
  material_id: number;
  material_nombre: string;
  ubicacion_id: number;
  ubicacion_nombre: string;
  cantidad: number;
  // Dimensiones de lámina (cm) si el material es laminar + categoría de inventario
  material_largo_cm?: number;
  material_ancho_cm?: number;
  material_unidad?: string;
  categoria_inventario_id?: number;
  categoria_inventario_nombre?: string;
  created_at: string;
  updated_at: string;
  // additional field for table rendering (e.g. minimum stock, unit if needed, we can get from material)
  material?: {
    id: number;
    nombre: string;
    unidad_medida?: {
      abreviatura: string;
    };
    costo_base: number;
    largo_cm?: number | null;
    ancho_cm?: number | null;
  };
}

export interface CategoriaInventario {
  id: number;
  nombre: string;
  tipo: 'MATERIAL' | 'PRODUCTO';
  orden: number;
  parent_id?: number | null;
}

export interface CierreInventarioItem {
  producto_id: number;
  nombre: string;
  codigo?: string | null;
  categoria: string;
  subcategoria?: string | null;
  cantidad: number;
  costo_unitario?: number | null;
  valor_costo?: number | null;
  precio_venta?: number | null;
  valor_venta?: number | null;
  sin_costo: boolean;
  costo_origen?: 'COMPRA' | 'CATALOGO' | null;
}

export interface CierreInventarioSubgrupo {
  nombre: string;
  items: CierreInventarioItem[];
  unidades: number;
  total_costo: number;
  total_venta: number;
  productos_sin_costo: number;
}

export interface CierreInventarioGrupo {
  nombre: string;
  subgrupos: CierreInventarioSubgrupo[];
  unidades: number;
  total_costo: number;
  total_venta: number;
  productos_sin_costo: number;
}

export interface CierreInventarioMoneda {
  moneda: string;
  unidades: number;
  total_costo: number;
  total_venta: number;
  productos_sin_costo: number;
  grupos: CierreInventarioGrupo[];
}

export interface CierreInventarioResponse {
  mes: string;
  desde: string;
  hasta: string;
  en_curso: boolean;
  diferencias_kardex: number;
  productos_con_diferencia: string[];
  kardex_desde?: string | null;
  por_moneda: CierreInventarioMoneda[];
}

export interface AlertaStock {
  material_id: number;
  material_nombre: string;
  stock_actual: number;
  stock_minimo: number;
  ubicacion_id: number;
  ubicacion_nombre: string;
}

export interface PagoEntradaCreate {
  metodo_caja_id: number;
  moneda_id: number;
  /** Monto pagado EN LA MONEDA de esa cuenta. */
  monto: number;
  /** Tasa humana del par (solo si la moneda del pago difiere de la compra). */
  tasa_pago?: number;
}

export interface MovimientoCreate {
  material_id: number;
  /** Opcional: sin ubicación, el backend registra el movimiento en el depósito principal. */
  ubicacion_id?: number;
  tipo: 'ENTRADA' | 'SALIDA' | 'AJUSTE' | 'DAÑO' | 'DEVOLUCION';
  cantidad: number;
  costo_unitario?: number;
  referencia_tipo?: string;
  referencia_id?: number;
  observaciones?: string;
  /** "La llevada": flete/aduana pagada además de la compra (opcional). Genera el gasto "FLETE / LLEVADA" desde la misma cuenta. */
  llevada?: number;
  /** ENTRADA pagada de contado: genera gasto "COMPRA DE INSUMOS" + salida de caja. */
  pagado_desde_metodo_caja_id?: number;
  /** Moneda en la que sale el dinero de la cuenta (default COP). */
  moneda_pago_id?: number;
  /** Tasa manual "1 [moneda_pago] = X COP". Obligatoria si moneda_pago ≠ COP. */
  tasa_pago?: number;
  /** Compra pagada de VARIAS maneras: un pago por cuenta/moneda. La suma
   * debe cuadrar con la compra. Si viene, manda sobre el pago clásico. */
  pagos?: PagoEntradaCreate[];
  /** Los montos cubren compra + flete, sin otro cargo a la cuenta principal. */
  pagos_incluyen_llevada?: boolean;
  /** Proveedor (dónde se compró) — opcional, solo entradas. */
  proveedor_id?: number;
  /** Nombre libre del proveedor: si coincide con un registro se linkea; si no, queda como texto. */
  proveedor_nombre?: string;
  /** Cliente para el que se compró el material — opcional, solo entradas. */
  cliente_id?: number;
  /** Nombre libre del cliente (misma mecánica que el proveedor). */
  cliente_nombre?: string;
  /** Zona del taller a la que va la compra — opcional, solo entradas (no cambia el departamento del insumo). */
  departamento?: string;
  /** Quién trajo/entregó la compra (texto libre) — opcional, solo entradas. */
  recibido_por?: string;
  /** Quién recibió/consumió el ítem — opcional, solo salidas de oficina. */
  consumido_por?: string;
  /** "Fiar": ENTRADA sin pagar → se registra automáticamente la deuda (cuenta por pagar). */
  fiar?: boolean;
  /** % de descuento aplicado (el neto ya viaja en costo_unitario); queda en el libro. */
  descuento_porcentaje?: number;
  /** Fecha real del movimiento (YYYY-MM-DD). Sin ella: hoy. No admite futuras. */
  fecha?: string;
}

export interface MovimientoResponse {
  id: number;
  material_id: number;
  ubicacion_id: number;
  tipo: string;
  cantidad: number;
  costo_unitario?: number;
  referencia_tipo?: string;
  referencia_id?: number;
  observaciones?: string;
  llevada?: number;
  pagado_desde_metodo_caja_id?: number | null;
  moneda_pago_id?: number | null;
  tasa_pago?: number | null;
  gasto_id?: number | null;
  pagos_incluyen_llevada?: boolean;
  fiar?: boolean;
  descuento_porcentaje?: number | null;
  proveedor_id?: number;
  proveedor_nombre?: string;
  cliente_id?: number;
  cliente_nombre?: string;
  departamento?: string | null;
  recibido_por?: string | null;
  consumido_por?: string | null;
  fecha?: string | null;
  created_at: string;
  updated_at: string;
}

/** Corrección de una ENTRADA manual. Los campos no enviados se conservan. */
export interface MovimientoUpdate {
  cantidad?: number;
  costo_unitario?: number;
  fecha?: string;
  proveedor_id?: number | null;
  proveedor_nombre?: string | null;
  cliente_id?: number | null;
  cliente_nombre?: string | null;
  departamento?: string | null;
  recibido_por?: string | null;
  observaciones?: string | null;
  pagado_desde_metodo_caja_id?: number | null;
  moneda_pago_id?: number | null;
  tasa_pago?: number | null;
  descuento_porcentaje?: number | null;
  llevada?: number | null;
  fiar?: boolean;
  pagos?: PagoEntradaCreate[] | null;
  pagos_incluyen_llevada?: boolean;
  motivo_correccion?: string;
}

export interface PagoEntradaResponse {
  metodo_caja_id: number;
  moneda_id: number;
  monto: number;
  tasa_pago?: number | null;
  monto_en_moneda_base: number;
}

export interface MovimientoDetalleResponse extends MovimientoResponse {
  pagos: PagoEntradaResponse[];
  pago_llevada?: PagoEntradaResponse | null;
}

export interface ProductoInventarioItem {
  id: number;
  producto_id: number;
  producto_nombre: string;
  producto_codigo?: string;
  es_reventa?: boolean;
  ubicacion_id: number;
  ubicacion_nombre: string;
  cantidad: number;
  costo_promedio?: number;
  stock_minimo?: number;
  created_at: string;
  updated_at: string;
}

export interface AlertaStockProducto {
  producto_id: number;
  producto_nombre: string;
  stock_actual: number;
  stock_minimo: number;
  ubicacion_id: number;
  ubicacion_nombre: string;
}

export interface MovimientoProductoCreate {
  producto_id: number;
  ubicacion_id: number;
  tipo: 'ENTRADA' | 'SALIDA' | 'AJUSTE' | 'DAÑO' | 'DEVOLUCION';
  cantidad: number;
  costo_unitario?: number;
  referencia_tipo?: string;
  referencia_id?: number;
  observaciones?: string;
  /** "La llevada": flete/aduana pagada además de la compra (opcional). */
  llevada?: number;
  /** ENTRADA pagada de contado: genera egreso automático + salida de esa caja. */
  pagado_desde_metodo_caja_id?: number;
  moneda_pago_id?: number;
  tasa_pago?: number;
  /** Compra pagada de VARIAS maneras (plásticos/reventa). */
  pagos?: PagoEntradaCreate[];
  pagos_incluyen_llevada?: boolean;
  /** Proveedor (dónde se compró) — opcional, solo entradas. */
  proveedor_id?: number;
  /** Nombre libre del proveedor (se linkea si coincide con un registro). */
  proveedor_nombre?: string;
  /** Cliente para el que se compró el producto — opcional, solo entradas. */
  cliente_id?: number;
  /** Nombre libre del cliente (misma mecánica que el proveedor). */
  cliente_nombre?: string;
  /** "Fiar": ENTRADA sin pagar → cuenta por pagar (igual que en insumos). */
  fiar?: boolean;
  /** % de descuento aplicado (el neto ya viaja en costo_unitario); queda en el libro. */
  descuento_porcentaje?: number;
  /** Fecha real del movimiento (YYYY-MM-DD). Sin ella: hoy. No admite futuras. */
  fecha?: string;
}

export interface MovimientoProductoResponse {
  id: number;
  producto_id: number;
  ubicacion_id: number;
  tipo: string;
  cantidad: number;
  costo_unitario?: number;
  referencia_tipo?: string;
  referencia_id?: number;
  observaciones?: string;
  llevada?: number;
  proveedor_id?: number;
  proveedor_nombre?: string;
  cliente_id?: number;
  cliente_nombre?: string;
  fecha?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CostoUnitarioRealMaterial {
  material_id: number;
  costo_compra: number;
  pasada_unitaria: number;
  costo_real: number;
}

// ---- Libro de Entradas y Salidas (consulta por rango de fechas) ----
export interface LibroFila {
  id: number;
  item_tipo: 'MATERIAL' | 'PRODUCTO' | 'CRUDO';
  item_id: number;
  item_nombre: string;
  unidad?: string | null;
  categoria?: string | null;
  fecha: string;
  tipo: 'ENTRADA' | 'SALIDA' | 'DEVOLUCION' | 'DANO';
  cantidad: number;
  costo_unitario?: number | null;
  costo_total?: number | null;
  llevada?: number | null;
  zona: string;
  ubicacion?: string | null;
  origen: string;
  proveedor?: string | null;
  cliente?: string | null;
  recibido_por?: string | null;
  consumido_por?: string | null;
  observaciones?: string | null;
  /** Registro de la compra (solo insumos): cuenta de pago, descuento y fiar. */
  descuento?: number | null;
  pagado_desde?: string | null;
  fiado?: boolean;
  fiado_a?: string | null;
  fiado_estado?: string | null;
}

export interface LibroZona {
  zona: string;
  label: string;
  movimientos: number;
  costo: number;
  sin_costo: number;
}

export interface LibroResumen {
  lado: string;
  desde: string;
  hasta: string;
  movimientos: number;
  costo_total: number;
  movimientos_sin_costo: number;
  por_zona: LibroZona[];
}

export interface LibroEntradasSalidas {
  resumen: LibroResumen;
  filas: LibroFila[];
  truncado: boolean;
}

export const inventarioService = {
  getInventario: async (params?: { material_id?: number; ubicacion_id?: number }): Promise<InventarioItem[]> => {
    const response = await api.get<InventarioItem[]>('/inventario/', { params });
    return response.data;
  },

  /** Costo real por unidad = compra + "la pasada" (llevada prorrateada de la última entrada). */
  getCostoUnitarioRealMaterial: async (materialId: number): Promise<CostoUnitarioRealMaterial> => {
    const response = await api.get<CostoUnitarioRealMaterial>(`/inventario/material/${materialId}/costo-unitario-real`);
    return response.data;
  },

  getAlertas: async (umbral: number = 8.0): Promise<AlertaStock[]> => {
    const response = await api.get<AlertaStock[]>('/inventario/alertas', {
      params: { umbral },
    });
    return response.data;
  },

  crearMovimiento: async (movimiento: MovimientoCreate): Promise<MovimientoResponse> => {    const response = await api.post<MovimientoResponse>('/inventario/movimiento', movimiento);
    return response.data;
  },

  actualizarMovimiento: async (
    movimientoId: number,
    movimiento: MovimientoUpdate,
  ): Promise<MovimientoResponse> => {
    const response = await api.put<MovimientoResponse>(
      `/inventario/movimiento/${movimientoId}`,
      movimiento,
    );
    return response.data;
  },

  anularMovimiento: async (movimientoId: number, motivo?: string): Promise<void> => {
    await api.delete(`/inventario/movimiento/${movimientoId}`, {
      params: motivo ? { motivo } : undefined,
    });
  },

  getKardex: async (materialId: number, limit: number = 100): Promise<MovimientoResponse[]> => {
    const response = await api.get<MovimientoResponse[]>(`/inventario/movimientos/material/${materialId}`, {
      params: { limit },
    });
    return response.data;
  },

  getMovimientoDetalle: async (movimientoId: number): Promise<MovimientoDetalleResponse> => {
    const response = await api.get<MovimientoDetalleResponse>(
      `/inventario/movimiento/${movimientoId}`,
    );
    return response.data;
  },

  // ---- Inventario de PRODUCTOS (terminados / de reventa) ----
  getInventarioProductos: async (params?: { producto_id?: number; ubicacion_id?: number; solo_reventa?: boolean }): Promise<ProductoInventarioItem[]> => {
    const response = await api.get<ProductoInventarioItem[]>('/inventario/productos', { params });
    return response.data;
  },

  getAlertasProductos: async (umbral: number = 8.0): Promise<AlertaStockProducto[]> => {
    const response = await api.get<AlertaStockProducto[]>('/inventario/productos/alertas', {
      params: { umbral },
    });
    return response.data;
  },

  crearMovimientoProducto: async (movimiento: MovimientoProductoCreate): Promise<MovimientoProductoResponse> => {
    const response = await api.post<MovimientoProductoResponse>('/inventario/producto/movimiento', movimiento);
    return response.data;
  },

  crearCompraMultiple: async (compra: CompraInventarioMultipleCreate): Promise<CompraInventarioMultipleResponse> => {
    const response = await api.post<CompraInventarioMultipleResponse>('/inventario/compra-multiple', compra);
    return response.data;
  },

  getEntradas: async (buscar: string, offset: number) => {
    const respuesta = await api.get<EntradaInventarioResumen[]>('/inventario/entradas', { params: { buscar: buscar || undefined, offset, limite: 25 } });
    return { entradas: respuesta.data, total: Number(respuesta.headers['x-total-count'] || 0) };
  },

  getEntrada: async (id: number): Promise<EntradaInventarioDetalle> => {
    const respuesta = await api.get<EntradaInventarioDetalle>(`/inventario/entradas/${id}`);
    return respuesta.data;
  },

  corregirEntrada: async (id: number, solicitud: CorreccionEntradaCreate): Promise<CompraInventarioMultipleResponse> => {
    const respuesta = await api.put<CompraInventarioMultipleResponse>(`/inventario/entradas/${id}`, solicitud);
    return respuesta.data;
  },

  eliminarEntrada: async (id: number, motivo: string, version: number): Promise<void> => {
    await api.delete(`/inventario/entradas/${id}`, { params: { motivo, version } });
  },

  getKardexProducto: async (productoId: number, limit: number = 100): Promise<MovimientoProductoResponse[]> => {
    const response = await api.get<MovimientoProductoResponse[]>(`/inventario/movimientos/producto/${productoId}`, {
      params: { limit },
    });
    return response.data;
  },

  // ---- Categorías de inventario (desglose en la UI) ----
  getCategorias: async (tipo?: 'MATERIAL' | 'PRODUCTO'): Promise<CategoriaInventario[]> => {
    const response = await api.get<CategoriaInventario[]>('/inventario/categorias', {
      params: tipo ? { tipo } : undefined,
    });
    return response.data;
  },

  crearCategoria: async (nombre: string, tipo: 'MATERIAL' | 'PRODUCTO', orden = 0, parentId?: number): Promise<CategoriaInventario> => {
    const response = await api.post<CategoriaInventario>('/inventario/categorias', { nombre, tipo, orden, parent_id: parentId });
    return response.data;
  },

  // ---- Cierre de inventario (reventa y plásticos) ----
  getCierreInventario: async (mes: string): Promise<CierreInventarioResponse> => {
    const response = await api.get<CierreInventarioResponse>('/inventario/cierre', { params: { mes } });
    return response.data;
  },

  // ---- Libro de Entradas y Salidas ----
  getLibro: async (params: {
    desde: string;
    hasta: string;
    lado: 'ENTRADAS' | 'SALIDAS';
    tipo_item?: 'TODOS' | 'MATERIAL' | 'PRODUCTO' | 'CRUDO';
    zona?: string;
    buscar?: string;
    categoria_id?: number;
    tipo_producto_id?: number;
  }): Promise<LibroEntradasSalidas> => {
    const response = await api.get<LibroEntradasSalidas>('/inventario/libro', { params });
    return response.data;
  },
};
export interface CompraInventarioMultipleCreate {
  operacion_id: string;
  fecha: string;
  proveedor_id?: number;
  proveedor_nombre?: string;
  recibido_por?: string;
  observaciones?: string;
  lineas: {
    linea_id?: string;
    tipo_item: 'MATERIAL' | 'PRODUCTO';
    material_id?: number;
    producto_id?: number;
    nuevo_material?: {
      nombre: string;
      unidad_medida_id: number;
      departamento?: string;
      categoria_inventario_id?: number;
    };
    nuevo_producto?: {
      nombre: string;
      codigo?: string;
      tipo_producto_id: number;
      moneda_id: number;
      categoria_inventario_id?: number;
      precio_venta_base?: number;
      stock_minimo?: number;
    };
    cantidad: number;
    precio_unitario: number;
    moneda_precio_id: number;
    tasa_precio_a_cop?: number;
    llevada_unitaria: number;
    llevada_total?: number | null;
    descuento_porcentaje: number;
    departamento?: string;
    ubicacion_id?: number;
    cliente_nombre?: string;
    observaciones?: string;
  }[];
  pagos: {
    pago_id?: string;
    metodo_caja_id: number;
    monto: number;
    tasa_cambio?: number;
    observacion?: string;
  }[];
}

export interface CompraInventarioMultipleResponse {
  compra_id: number;
  saldo_actual?: string | number;
  total_en_moneda_base: number;
  pagado_en_moneda_base: number;
  saldo_en_moneda_base: number;
  cuenta_por_pagar_id?: number | null;
  lineas: {
    tipo_item: 'MATERIAL' | 'PRODUCTO';
    item_id: number;
    nombre: string;
    cantidad: number;
    total_en_moneda_base: number;
  }[];
}

export interface CapturaEntrada extends CompraInventarioMultipleCreate {
  lineas: (CompraInventarioMultipleCreate['lineas'][number] & {
    nombre: string;
    unidad?: string | null;
    item_id: number;
    movimiento_id: number;
  })[];
  pagos: (CompraInventarioMultipleCreate['pagos'][number] & {
    moneda_id: number;
    codigo: string;
    gasto_id: number;
    movimiento_caja_id: number;
  })[];
}

export interface EntradaInventarioResumen {
  compra_id: number;
  fecha: string;
  proveedor_nombre: string | null;
  recibido_por: string | null;
  articulos: string;
  total_en_moneda_base: string;
  pagado_en_moneda_base: string;
  saldo_actual: string;
  cuenta_por_pagar_id: number | null;
  version: number;
  historica: boolean;
}

export interface EntradaInventarioDetalle extends EntradaInventarioResumen {
  datos: CapturaEntrada;
  original: CapturaEntrada;
  created_at: string;
  abonado_posterior: string;
  descontado_posterior: string;
  historial: { motivo: string; fecha: string; usuario_id: number; antes: CapturaEntrada; despues: CapturaEntrada }[];
}

export interface CorreccionEntradaCreate {
  operacion_id: string;
  version: number;
  motivo: string;
  entrada: CompraInventarioMultipleCreate;
}
