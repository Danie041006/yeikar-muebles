import React, { useEffect, useState, useCallback, useRef, useMemo, useDeferredValue } from 'react';
import { useNavigate } from 'react-router-dom';
import { inventarioService, InventarioItem, AlertaStock, MovimientoResponse, MovimientoUpdate, ProductoInventarioItem, AlertaStockProducto, MovimientoProductoResponse, CategoriaInventario, type EntradaInventarioDetalle } from '../services/inventarioService';
import { productosService, type MonedaInfo } from '../services/productosService';
import { crudoService, produccionService, type Crudo, type CrudoMovimiento, type RetrabajoAbierto } from '../services/produccionService';
import { subirAdjunto, eliminarAdjunto, TIPO_ADJUNTO, type AdjuntoInfo } from '../services/adjuntosService';
import { cuentasService } from '../services/cuentasService';
import api from '../services/api';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';
import { motion } from 'framer-motion';
import { ReceiptText } from 'lucide-react';
import { SearchSelect, ResponsiveDataTable, MontoInput, type DataColumn } from '../components/ui';
import AdjuntoImagen from '../components/AdjuntoImagen';
import PagosMixtosEditor, { equivalenteTotal, pagosCompletos, toleranciaPagos, type PagoMixtoRow } from '../components/Inventario/PagosMixtosEditor';
import CompraMultipleModal from '../components/Inventario/CompraMultipleModal';
import EntradasRegistradas from '../components/Inventario/EntradasRegistradas';
import CierreInventarioTab from '../components/Inventario/CierreInventarioTab';
import { resolverParMonedas, convertirMonedaHumana, extractErrorMessage, fmtNumero } from '../utils/format';
import { hoyVE } from '../utils/fechas';

interface Ubicacion {
  id: number;
  nombre: string;
}

interface Material {
  id: number;
  nombre: string;
  unidad_medida_id: number;
  unidad_medida?: {
    abreviatura: string;
    nombre: string;
  };
  costo_base: number;
  stock_minimo?: number;
  largo_cm?: number | null;
  ancho_cm?: number | null;
  categoria_inventario_id?: number | null;
  departamento?: string | null;
  // Unidades de uso (líquidos/densos): 1 [nombre] = factor_base unidades base.
  unidades_uso?: { id?: number; nombre: string; factor_base: number; activo?: boolean }[];
}

  interface Product {
  id: number;
  nombre: string;
  codigo?: string;
  activo?: boolean;
  stock_minimo?: number;
  es_reventa?: boolean;
  es_exhibicion?: boolean;
  moneda_id?: number | null;
  moneda?: MonedaInfo | null;
  categoria_inventario_id?: number | null;
  precio_costo_base?: number | null;
  precio_venta_base?: number | null;
  fotos?: { id?: number; mime?: string; url?: string }[];
}

type Tab = 'insumos' | 'productos' | 'plasticos' | 'exhibicion' | 'crudo' | 'cierre';

const TIPOS_MOVIMIENTO = ['ENTRADA', 'SALIDA', 'AJUSTE', 'DAÑO', 'DEVOLUCION'];

// Ayuda contextual por tipo de movimiento (se muestra bajo los botones)
const HINTS_TIPO: Record<string, string> = {
  ENTRADA: 'Suma stock. Si pagas de contado elige la cuenta; si la dejas vacía queda fiado al proveedor.',
  SALIDA: 'Resta stock del depósito (consumo o despacho).',
  AJUSTE: 'Corrige el stock al valor contado en inventario físico.',
  'DAÑO': 'Resta stock por merma o daño.',
  DEVOLUCION: 'Devuelve stock al depósito.',
};

// Color del botón activo según tipo de movimiento
const TIPO_BTN_ACTIVO: Record<string, string> = {
  ENTRADA: 'bg-green-600 border-green-600',
  SALIDA: 'bg-red-500 border-red-500',
  AJUSTE: 'bg-slate-500 border-slate-500',
  'DAÑO': 'bg-amber-500 border-amber-500',
  DEVOLUCION: 'bg-sky-600 border-sky-600',
};

/** Quita acentos y pasa a mayúsculas: compara "Exhibición" con "EXHIBICION". */
const quitarAcentos = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const esNombreExhibicion = (nombre?: string | null) =>
  !!nombre && quitarAcentos(nombre).toUpperCase().includes('EXHIBIC');
/** Rubro PLÁSTICOS: mismo nombre en tipo_producto y categoria_inventario.
 *  Las categorías se subdividen por línea (PLÁSTICOS HOGAR / PLÁSTICOS DURARESINA). */
const esNombrePlasticos = (nombre?: string | null) =>
  !!nombre && quitarAcentos(nombre).toUpperCase().startsWith('PLASTICOS');

/** Una categoría es hoja si ninguna otra la tiene como padre. Los productos se
 *  asignan a la hoja; la raíz solo agrupa (ELECTRODOMÉSTICOS → NEVERAS). */
const esCategoriaHoja = (categoria: CategoriaInventario, categorias: CategoriaInventario[]) =>
  !categorias.some((otra) => otra.parent_id === categoria.id);

/** "ELECTRODOMÉSTICOS · NEVERAS" para que el selector no confunda la jerarquía. */
const etiquetaCategoria = (categoria: CategoriaInventario, categorias: CategoriaInventario[]) => {
  const padre = categoria.parent_id
    ? categorias.find((otra) => otra.id === categoria.parent_id)
    : undefined;
  return padre ? `${padre.nombre} · ${categoria.nombre}` : categoria.nombre;
};

const MONEDA_BASE_ID = 1; // COP

// Departamentos del taller para el inventario de insumos. Tendido no es
// departamento propio: sus insumos se marcan EBANISTERIA. Sin departamento
// = insumo transversal/general.
const DEPARTAMENTOS: { valor: string; label: string }[] = [
  { valor: 'EBANISTERIA', label: 'Ebanistería' },
  { valor: 'PREPARACION', label: 'Preparación' },
  { valor: 'PINTURA', label: 'Pintura' },
  { valor: 'TAPICERIA', label: 'Tapicería' },
  { valor: 'VIDRIERIA', label: 'Vidriería' },
  { valor: 'TERMINACION', label: 'Terminación' },
  { valor: 'OFICINA', label: 'Oficina' },
];
const labelDepartamento = (d: string | null | undefined) =>
  DEPARTAMENTOS.find((x) => x.valor === d)?.label ?? (d || null);

// Un solo Intl.NumberFormat para toda la página: `toLocaleString('es-ES')`
// construye un formateador nuevo en cada llamada y la tabla lo usa miles de
// veces por render (era parte del costo de ~1,3 s por tecla).
const nfES = new Intl.NumberFormat('es-ES');
const fmtES = (n: number) => nfES.format(n);

interface FilaExhibicion {
  producto_id: number;
  nombre: string;
  codigo?: string;
  fotoUrl?: string;
  precioUsd: number;
  stock: number;
  esExhibicion: boolean;
}

const buildFilaExhibicion = (p: Product, stock: number): FilaExhibicion => ({
  producto_id: p.id,
  nombre: p.nombre,
  codigo: p.codigo,
  fotoUrl: p.fotos?.[0]?.url,
  precioUsd: Number(p.precio_venta_base ?? p.precio_costo_base ?? 0),
  stock,
  esExhibicion: !!p.es_exhibicion,
});

const valorFilaExhibicion = (f: FilaExhibicion) => f.stock * f.precioUsd;

const rowKeyMaterial = (m: Material) => m.id;
const rowKeyProducto = (p: Product) => p.id;
const rowKeyExhibicion = (f: FilaExhibicion) => f.producto_id;
const rowKeyCrudo = (c: Crudo) => c.id;

function parsePagoKey(key: string): { cuentaId: number | null; monedaId: number | null } {
  const [cuentaId, monedaId] = (key || '').split(':');
  return {
    cuentaId: cuentaId ? Number(cuentaId) : null,
    monedaId: monedaId ? Number(monedaId) : null,
  };
}

export default function Inventario() {
  const toast = useToast();
  const navigate = useNavigate();
  const { user } = useAuth();
  interface UnidadMedida {
    id: number;
    nombre: string;
    abreviatura: string;
  }

  const [tab, setTab] = useState<Tab>('insumos');

  // ── Estado compartido ----
  const [ubicaciones, setUbicaciones] = useState<Ubicacion[]>([]);
  const [unidades, setUnidades] = useState<UnidadMedida[]>([]);
  const [monedas, setMonedas] = useState<MonedaInfo[]>([]);
  // Métodos de caja (Efectivo, Nequi, Bancolombia...): para el egreso
  // automático al comprar reventa de contado.
  const [metodosCaja, setMetodosCaja] = useState<{ id: number; nombre: string }[]>([]);
  const [loading, setLoading] = useState(true);

  // ---- Insumos ----
  const [inventario, setInventario] = useState<InventarioItem[]>([]);
  const [alertas, setAlertas] = useState<AlertaStock[]>([]);
  const [materiales, setMateriales] = useState<Material[]>([]);
  const [search, setSearch] = useState('');
  const [selectedMaterialId, setSelectedMaterialId] = useState<number | null>(null);
  const [detalleTab, setDetalleTab] = useState<'movimiento' | 'editar' | 'historial'>('movimiento');
  const [kardex, setKardex] = useState<MovimientoResponse[]>([]);
  const [loadingKardex, setLoadingKardex] = useState(false);
  // Corrección / anulación de una ENTRADA manual (stock + gasto + caja).
  const [movimientoEditando, setMovimientoEditando] = useState<MovimientoResponse | null>(null);
  const [formEditarMov, setFormEditarMov] = useState<{
    cantidad: string;
    precio_moneda: string;
    moneda_precio_id: number;
    tasa_precio: string;
    fecha: string;
    proveedor_nombre: string;
    cliente_nombre: string;
    departamento: string;
    recibido_por: string;
    observaciones: string;
    descuento_porcentaje: string;
    llevada_unidad: string;
    pago_key: string;
    tasa_pago: string;
    monto_principal: string;
    motivo_correccion: string;
  } | null>(null);
  const [pagosEdicion, setPagosEdicion] = useState<PagoMixtoRow[]>([]);
  const [cargandoDetalleMov, setCargandoDetalleMov] = useState(false);
  const [guardandoEdicionMov, setGuardandoEdicionMov] = useState(false);
  const [movimientoAnulando, setMovimientoAnulando] = useState<MovimientoResponse | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');
  const [anulandoMov, setAnulandoMov] = useState(false);
  // Categorías de inventario (desglose: LÁMINAS MDF, ESPUMA, PINTURA...)
  const [categoriasMaterial, setCategoriasMaterial] = useState<CategoriaInventario[]>([]);
  const [categoriasProducto, setCategoriasProducto] = useState<CategoriaInventario[]>([]);
  const [filtroCatMaterial, setFiltroCatMaterial] = useState<number | null>(null);
  const [filtroCatProducto, setFiltroCatProducto] = useState<number | null>(null);
  // Departamento del taller activo en el tab Insumos (null = todos, 'GENERAL' = sin departamento)
  const [filtroDepto, setFiltroDepto] = useState<string | null>(null);

  // Pagos mixtos: cuentas adicionales con las que pagó una misma entrada
  const [pagosExtraMaterial, setPagosExtraMaterial] = useState<PagoMixtoRow[]>([]);
  // Ídem para las entradas de plásticos/reventa y demás productos
  const [pagosExtraProducto, setPagosExtraProducto] = useState<PagoMixtoRow[]>([]);
  // Monto explícito de la PRIMERA cuenta cuando la compra se paga de varias
  const [montoPrincipalMaterial, setMontoPrincipalMaterial] = useState('');
  const [montoPrincipalProducto, setMontoPrincipalProducto] = useState('');

  // Formulario de movimiento de MATERIAL (dentro del panel)
  const [movMaterial, setMovMaterial] = useState({
    tipo: 'ENTRADA',
    fecha: hoyVE(), // fecha real del movimiento (por defecto hoy; admite días anteriores)
    cantidad: '',
    costo_unitario: '',
    precio_moneda: '', // precio unitario en `moneda_precio_id` (ej. USD); calcula el COP
    moneda_precio_id: MONEDA_BASE_ID, // moneda en la que se digita el precio (1 = COP)
    tasa_precio: '',
    descuento_porcentaje: '',
    observaciones: '',
    pago_key: '',   // "cuentaId:monedaId" — vacío = a crédito
    tasa_pago: '',
    llevada: '',    // "la llevada": flete/aduana (opcional)
    proveedor_nombre: '', // dónde se compró (texto libre, opcional, solo entradas)
    cliente_nombre: '',  // comprado para un cliente específico (texto libre, opcional)
    departamento: '',    // zona del taller a la que va ('' = general), solo entradas
    recibido_por: '',    // quién trajo la compra (texto libre, solo entradas)
  });
  const [savingMov, setSavingMov] = useState(false);

  // Cuentas con su moneda para pagos de contado (una cuenta puede tener varias)
  interface CuentaMonedaOpcion { key: string; cuentaId: number; nombre: string; monedaId: number; codigo: string; }
  const [cuentasPago, setCuentasPago] = useState<CuentaMonedaOpcion[]>([]);

  // ── Pago de contado en entradas ──
  const parsePagoKeyLocal = parsePagoKey;
  const codMonedaDe = (mid: number | null | undefined) =>
    monedas.find((m) => m.id === Number(mid))?.codigo ?? 'COP';

  // Edición de insumo (dentro del panel)
  const [editMaterialEsLamina, setEditMaterialEsLamina] = useState(false);
  const [editMaterial, setEditMaterial] = useState({
    nombre: '', costo_base: '', stock_minimo: '8',
    largo_cm: '', ancho_cm: '', categoria_inventario_id: '',
    departamento: null as string | null,
    unidad_medida_id: '',
  });
  // Unidades de USO del insumo (líquidos/densos): cómo lo consume el taller.
  // `valor` se interpreta según `invertida`:
  //   false → "1 [BASE] = valor [NOMBRE]" · true → "1 [NOMBRE] = valor [BASE]"
  interface FilaUnidadUso { nombre: string; valor: string; invertida: boolean }
  const [unidadesUsoEdit, setUnidadesUsoEdit] = useState<FilaUnidadUso[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingMaterial, setDeletingMaterial] = useState(false);

  // ---- Productos (terminados / reventa) ----
  const [invProductos, setInvProductos] = useState<ProductoInventarioItem[]>([]);
  const [alertasProductos, setAlertasProductos] = useState<AlertaStockProducto[]>([]);
  const [productos, setProductos] = useState<Product[]>([]);
  const [searchProducto, setSearchProducto] = useState('');
  const [selectedProductoId, setSelectedProductoId] = useState<number | null>(null);
  const [kardexProducto, setKardexProducto] = useState<MovimientoProductoResponse[]>([]);
  const [loadingKardexProducto, setLoadingKardexProducto] = useState(false);

  // Formulario de movimiento de PRODUCTO (dentro del panel)
  const [movProducto, setMovProducto] = useState({
    ubicacion_id: '',
    tipo: 'ENTRADA',
    fecha: hoyVE(), // fecha real del movimiento (por defecto hoy; admite días anteriores)
    cantidad: '',
    costo_unitario: '',
    descuento_porcentaje: '',
    pagado_desde_metodo_caja_id: '',   // key "cuentaId:monedaId"
    moneda_pago_id: '',
    tasa_pago: '',
    observaciones: '',
    llevada: '',    // "la llevada": flete/aduana (opcional)
    proveedor_nombre: '', // dónde se compró (texto libre, opcional, solo entradas)
    cliente_nombre: '',  // comprado para un cliente específico (texto libre, opcional)
  });
  const [savingMovProd, setSavingMovProd] = useState(false);
  // Tab del modal de producto (movimiento / editar / historial).
  const [detalleTabProducto, setDetalleTabProducto] = useState<'movimiento' | 'editar' | 'historial'>('movimiento');
  // Edición inline del producto (tab EDITAR del modal).
  const [editProducto, setEditProducto] = useState({ nombre: '', codigo: '', precio_venta_base: '', precio_costo_base: '', stock_minimo: '', categoria_inventario_id: '' });
  const [savingEditProd, setSavingEditProd] = useState(false);

  // ---- Crudo: panel de detalle con movimientos (misma UI que insumos) ----
  const [selectedCrudoId, setSelectedCrudoId] = useState<number | null>(null);
  const [kardexCrudo, setKardexCrudo] = useState<CrudoMovimiento[]>([]);
  const [loadingKardexCrudo, setLoadingKardexCrudo] = useState(false);
  const [movCrudo, setMovCrudo] = useState({ tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', observaciones: '' });
  const [savingMovCrudo, setSavingMovCrudo] = useState(false);
  // Tab del modal de crudo (movimiento / editar / historial).
  const [detalleTabCrudo, setDetalleTabCrudo] = useState<'movimiento' | 'editar' | 'historial'>('movimiento');
  const [editCrudo, setEditCrudo] = useState({ nombre: '', ubicacion_id: '', activo: true });
  const [fotoEditCrudo, setFotoEditCrudo] = useState<File | null>(null);
  const [fotoEditCrudoPreview, setFotoEditCrudoPreview] = useState<string | null>(null);
  const fotoEditCrudoCameraRef = useRef<HTMLInputElement>(null);
  const fotoEditCrudoGalleryRef = useRef<HTMLInputElement>(null);
  const handleFotoEditCrudo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (fotoEditCrudoPreview) URL.revokeObjectURL(fotoEditCrudoPreview);
    setFotoEditCrudo(file);
    setFotoEditCrudoPreview(file ? URL.createObjectURL(file) : null);
    e.target.value = '';
  };
  const [savingEditCrudo, setSavingEditCrudo] = useState(false);

  // ---- Exhibición (piezas mostradas, no rotan como venta normal) ----
  // Todas las filas de producto_inventario se filtran por ubicación con
  // nombre tipo "EXHIBIC..." (client-side: la ubicación es dato, no código).
  const [productosTodos, setProductosTodos] = useState<Product[]>([]);
  // Piezas de exhibición con fetch PROPIO: el listado general está truncado
  // (limite 1000) y una pieza recién creada puede quedar fuera de él.
  const [productosExh, setProductosExh] = useState<Product[]>([]);
  const [tiposProducto, setTiposProducto] = useState<{ id: number; nombre: string }[]>([]);
  const [searchExhibicion, setSearchExhibicion] = useState('');
  // Modal "Nueva Pieza": alta de una pieza de exhibición con solo nombre,
  // precio en dólares y cantidad. El resto (producción, nómina, costos) se
  // gestiona desde Producción.
  const [showPiezaModal, setShowPiezaModal] = useState(false);
  const [newPieza, setNewPieza] = useState({ nombre: '', precio_usd: '', costo_usd: '' });
  const [fotoPieza, setFotoPieza] = useState<File | null>(null);
  const [fotoPiezaPreview, setFotoPiezaPreview] = useState<string | null>(null);
  const [savingPieza, setSavingPieza] = useState(false);
  // Editar pieza existente: nombre, precios USD y foto (agregar/quitar).
  // El STOCK NO se edita aquí: se mueve con movimientos/producción.
  const [editarPieza, setEditarPieza] = useState<Product | null>(null);
  const [epForm, setEpForm] = useState({ nombre: '', precio_usd: '', costo_usd: '' });
  const [fotoEp, setFotoEp] = useState<File | null>(null);
  const [fotoEpPreview, setFotoEpPreview] = useState<string | null>(null);
  const [quitarFotoEp, setQuitarFotoEp] = useState(false);
  const [savingEp, setSavingEp] = useState(false);
  // Foto ampliada a pantalla completa (clic en la foto del detalle).
  const [fotoGrande, setFotoGrande] = useState<string | null>(null);
  // Modal "Orden de Producción": fabricar la pieza (etapas, consumos, nómina).
  const [producirPieza, setProducirPieza] = useState<{ producto_id: number; nombre: string } | null>(null);
  const [savingProducir, setSavingProducir] = useState(false);
  // Retrabajo de la pieza: la saca del showroom (apartada, no vendible) y al
  // finalizar vuelve con su costo + el costo real del retoque.
  const [retrabajosAbiertos, setRetrabajosAbiertos] = useState<RetrabajoAbierto[]>([]);
  const [retrabajarPieza, setRetrabajarPieza] = useState<{ producto_id: number; nombre: string } | null>(null);
  const [retrabajoForm, setRetrabajoForm] = useState({ motivo: '', cliente: '' });
  const [savingRetrabajo, setSavingRetrabajo] = useState(false);

  // ---- Productos en Crudo (ítem libre de inventario) ----
  const [crudo, setCrudo] = useState<Crudo[]>([]);
  const crudoSeleccionado = crudo.find((c) => c.id === selectedCrudoId) ?? null;
  const [loadingCrudo, setLoadingCrudo] = useState(false);
  // Alta manual de ítem en crudo.
  const [showCrudoModal, setShowCrudoModal] = useState(false);
  const [newCrudo, setNewCrudo] = useState({ nombre: '', cantidad: '', costo: '' });
  const [fotoCrudo, setFotoCrudo] = useState<File | null>(null);
  const [fotoCrudoPreview, setFotoCrudoPreview] = useState<string | null>(null);
  const fotoCrudoCameraRef = useRef<HTMLInputElement>(null);
  const fotoCrudoGalleryRef = useRef<HTMLInputElement>(null);
  const handleFotoCrudo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (fotoCrudoPreview) URL.revokeObjectURL(fotoCrudoPreview);
    setFotoCrudo(file);
    setFotoCrudoPreview(file ? URL.createObjectURL(file) : null);
    e.target.value = '';
  };
  const quitarFotoCrudo = () => {
    if (fotoCrudoPreview) URL.revokeObjectURL(fotoCrudoPreview);
    setFotoCrudo(null);
    setFotoCrudoPreview(null);
  };
  const [savingCrudo, setSavingCrudo] = useState(false);
  // Modal "Asignar a pedido"
  const [asignarCrudoTarget, setAsignarCrudoTarget] = useState<Crudo | null>(null);
  const [detallePedidoInput, setDetallePedidoInput] = useState('');
  const [asignando, setAsignando] = useState(false);

  const [showMaterialModal, setShowMaterialModal] = useState(false);
  const [showCompraMultiple, setShowCompraMultiple] = useState(false);
  const [showEntradasRegistradas, setShowEntradasRegistradas] = useState(false);
  const [entradaCorregir, setEntradaCorregir] = useState<EntradaInventarioDetalle | undefined>();
  // Las dimensiones de lámina no se muestran de entrada (confunden al crear un
  // insumo normal): solo aparecen si el material es laminar.
  const [newMaterialEsLamina, setNewMaterialEsLamina] = useState(false);
  const [newMaterial, setNewMaterial] = useState({
    nombre: '',
    costo_base: '',
    unidad_medida_id: '',
    stock_minimo: '8',
    largo_cm: '',   // dimensiones de lámina (cm) — solo materiales laminares
    ancho_cm: '',
    categoria_inventario_id: '',
    departamento: null as string | null,
  });

  // Modal "Nuevo Producto de Reventa"
  const [showProductoModal, setShowProductoModal] = useState(false);
  const [newProducto, setNewProducto] = useState({
    nombre: '',
    codigo: '',
    linea: '',                 // Línea de plástico: categoria_inventario HOGAR / DURARESINA
    categoria_id: '',           // Categoría de reventa (COLCHONES / ELECTRODOMÉSTICOS → ...)
    costo_base: '',             // Precio lista del proveedor (opcional)
    precio_venta: '',           // Precio de venta al público (opcional)
    descuento_porcentaje: '',   // % Descuento por pronto pago / al mayor (opcional)
    stock_minimo: '8',
    // Un producto NUEVO nace sin stock: solo entra si el usuario escribe una
    // cantidad inicial (compra). Antes venía "1" y todo producto nuevo
    // aparecía con una unidad fantasma.
    cantidad_inicial: '0',
    fecha: hoyVE(),     // fecha real de la entrada inicial (por defecto hoy; admite días anteriores)
    cuenta_pago_id: '', // key "cuentaId:monedaId" — de qué caja salió el dinero (vacío = fiado)
    proveedor_nombre: '', // proveedor de la entrada inicial (obligatorio si queda fiada)
    tasa_pago: '',      // 1 [moneda_pago] = X COP (manual, obligatoria si aplica)
    moneda_id: '', // string para SearchSelect; default USD cuando cargan las monedas
  });
  const [savingProducto, setSavingProducto] = useState(false);
  const [savingMaterial, setSavingMaterial] = useState(false);
  const [fotoProducto, setFotoProducto] = useState<File | null>(null);
  const [fotoProductoPreview, setFotoProductoPreview] = useState<string | null>(null);

  /** Los productos de reventa se compran en USD; si no existe, primera moneda o COP. */
  const idMonedaPorDefecto = () => {
    const usd = monedas.find(m => m.codigo === 'USD');
    return String(usd?.id ?? monedas[0]?.id ?? 1);
  };

  // Al cargar el catálogo de monedas, preseleccionar la moneda por defecto.
  useEffect(() => {
    if (monedas.length && !newProducto.moneda_id) {
      setNewProducto(prev => ({ ...prev, moneda_id: idMonedaPorDefecto() }));
    }
  }, [monedas]); // eslint-disable-line react-hooks/exhaustive-deps

  const monedaSeleccionada = monedas.find(m => String(m.id) === newProducto.moneda_id);
  const simboloPrecio = monedaSeleccionada?.simbolo || '$';

  /** Carga (o recarga) el catálogo mínimo de cuentas para pagos de entradas.
   * Se usa como respaldo si la carga inicial falló o quedó vacía: Paola y
   * cualquier usuario con Inventario deben poder elegir la cuenta aunque no
   * tengan el módulo completo de Cuentas. */
  const cargarCuentasPago = useCallback(async () => {
    try {
      const cuentas = await cuentasService.getOperativas();
      setCuentasPago(cuentas.map((c) => ({
        key: `${c.id}:${c.moneda_id ?? 1}`,
        cuentaId: c.id,
        nombre: c.nombre,
        monedaId: c.moneda_id ?? 1,
        codigo: c.moneda_codigo || 'COP',
      })));
    } catch (error) {
      console.error('No se pudieron cargar las cuentas operativas:', error);
    }
  }, []);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const [ubiData, uniData, monData, cuentasData, catsMat, catsProd, tiposData] = await Promise.all([
        api.get<Ubicacion[]>('/catalogos/ubicacion/'),
        api.get<UnidadMedida[]>('/catalogos/unidad-medida/'),
        api.get<MonedaInfo[]>('/catalogos/moneda/'),
        cuentasService.getOperativas().catch(() => []),
        inventarioService.getCategorias('MATERIAL').catch(() => []),
        inventarioService.getCategorias('PRODUCTO').catch(() => []),
        api.get<{ id: number; nombre: string }[]>('/catalogos/tipo-producto/').catch(() => null),
      ]);
      setUbicaciones(ubiData.data);
      setUnidades(uniData.data);
      setMonedas(monData.data.filter(m => m.activo !== false));
      setCategoriasMaterial(catsMat);
      setCategoriasProducto(catsProd);
      setTiposProducto(Array.isArray(tiposData) ? tiposData : (tiposData?.data ?? []));
      // Catálogo mínimo de cuentas (id, nombre y SU moneda). Sin saldos: basta
      // para elegir de qué cuenta salió/entró el dinero. Se listan TODAS las
      // cuentas activas.
      const metodos: { id: number; nombre: string }[] = [];
      const opciones: CuentaMonedaOpcion[] = [];
      for (const c of cuentasData) {
        metodos.push({ id: c.id, nombre: c.nombre });
        opciones.push({
          key: `${c.id}:${c.moneda_id ?? 1}`,
          cuentaId: c.id,
          nombre: c.nombre,
          monedaId: c.moneda_id ?? 1,
          codigo: c.moneda_codigo || 'COP',
        });
      }
      setMetodosCaja(metodos);
      setCuentasPago(opciones);
    } catch (error) {
      console.error('Error fetching catalog data:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchInsumos = useCallback(async () => {
    try {
      const [invData, alertsData, matData] = await Promise.all([
        inventarioService.getInventario(),
        inventarioService.getAlertas(8.0),
        api.get<Material[]>('/material/?limite=1000'),
      ]);

      const matMap = new Map(matData.data.map(m => [m.id, m]));
      const enrichedInv = invData.map((item) => ({
        ...item,
        material: matMap.get(item.material_id),
      }));

      setInventario(enrichedInv);
      setAlertas(alertsData);
      setMateriales(matData.data);
    } catch (error) {
      console.error('Error fetching inventory data:', error);
    }
  }, []);

  const fetchProductos = useCallback(async () => {
    try {
      // Stock COMPLETO (todas las ubicaciones): la tab de reventa agrupa por
      // producto y la de exhibición filtra por ubicación "EXHIBIC...".
      const [invData, alertsData, prodData, todosData, exhData] = await Promise.all([
        inventarioService.getInventarioProductos(),
        inventarioService.getAlertasProductos(8.0),
        productosService.getProductos(undefined, { es_reventa: true, limite: 1000 }),
        productosService.getProductos(undefined, { limite: 1000 }),
        productosService.getProductos(undefined, { es_exhibicion: true, limite: 1000 }),
      ]);
      setInvProductos(invData);
      setAlertasProductos(alertsData);
      setProductos(prodData);
      setProductosTodos(todosData);
      setProductosExh(exhData);
    } catch (error) {
      console.error('Error fetching product inventory:', error);
    }
  }, []);

  const fetchCrudo = useCallback(async () => {
    setLoadingCrudo(true);
    try {
      const data = await crudoService.getCrudo();
      setCrudo(data);
    } catch (error) {
      console.error('Error fetching crudo inventory:', error);
    } finally {
      setLoadingCrudo(false);
    }
  }, []);

  const fetchRetrabajos = useCallback(async () => {
    try {
      const data = await produccionService.getRetrabajosAbiertos();
      setRetrabajosAbiertos(data);
    } catch (error) {
      // Sin permiso del módulo Producción o sin red: simplemente no se marca
      // el chip "EN RETRABAJO" (la pieza sin stock tampoco se puede vender).
      console.error('Error fetching retrabajos:', error);
    }
  }, []);

  useEffect(() => {
    fetchData();
    fetchInsumos();
    fetchProductos();
    fetchCrudo();
    fetchRetrabajos();
  }, [fetchData, fetchInsumos, fetchProductos, fetchCrudo, fetchRetrabajos]);

  const handleCompraMultipleCreada = async (compra: Awaited<ReturnType<typeof inventarioService.crearCompraMultiple>>) => {
    const eraCorreccion = Boolean(entradaCorregir);
    const saldo = Number(compra.saldo_actual ?? compra.saldo_en_moneda_base);
    setShowCompraMultiple(false);
    setEntradaCorregir(undefined);
    toast.success(
      eraCorreccion ? `Entrada corregida. Pendiente actual: ${fmtNumero(saldo, 2)} COP.`
        : compra.saldo_en_moneda_base > 0
          ? `Entrada de inventario registrada. Saldo pendiente: ${fmtNumero(compra.saldo_en_moneda_base, 2)} COP.`
          : 'Entrada de inventario registrada y pagada.',
    );
    await Promise.all([fetchInsumos(), fetchProductos()]);
  };

  const handleCreateCrudo = async (e: React.FormEvent) => {
    e.preventDefault();
    const nombre = newCrudo.nombre.trim();
    if (!nombre) return;
    const cantidad = parseFloat(newCrudo.cantidad || '0') || 0;
    const costo = parseFloat(newCrudo.costo || '0') || 0;
    if (cantidad < 0 || costo < 0) {
      toast.error('Stock y costo no pueden ser negativos.');
      return;
    }
    setSavingCrudo(true);
    try {
      // Lo YA HECHO entra con stock + costo de referencia (base del futuro
      // egreso) sin descontar materiales ni generar nómina. Lo que se va a
      // producir se crea en 0 y luego pasa por Producción de Crudos.
      const creado = await crudoService.crearCrudo({
        nombre,
        cantidad,
        costo_unitario: costo > 0 ? costo : null,
      });
      if (fotoCrudo) {
        try {
          await subirAdjunto(fotoCrudo, TIPO_ADJUNTO.CRUDO, creado.id);
        } catch {
          /* la foto es opcional */
        }
      }
      setShowCrudoModal(false);
      setNewCrudo({ nombre: '', cantidad: '', costo: '' });
      quitarFotoCrudo();
      toast.success(
        cantidad > 0
          ? `Ítem en crudo registrado con ${cantidad.toLocaleString('es-ES')} en stock.`
          : 'Ítem en crudo registrado (sin stock: listo para producir).'
      );
      fetchCrudo();
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al registrar el ítem en crudo.'));
    } finally {
      setSavingCrudo(false);
    }
  };

  const handleAsignarCrudo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!asignarCrudoTarget) return;
    const detalleId = Number(detallePedidoInput);
    if (!detalleId) {
      toast.error('Indica el ID del detalle de pedido.');
      return;
    }
    setAsignando(true);
    try {
      await crudoService.asignarCrudo(asignarCrudoTarget.id, detalleId);
      const asignadoId = asignarCrudoTarget.id;
      setAsignarCrudoTarget(null);
      setDetallePedidoInput('');
      toast.success('Pieza de crudo asignada al pedido. Se descontó del stock.');
      fetchCrudo();
      // Si el panel del ítem está abierto, su historial también cambia.
      if (selectedCrudoId === asignadoId) refrescarKardexCrudo(asignadoId);
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'No se pudo asignar el crudo al pedido.'));
    } finally {
      setAsignando(false);
    }
  };

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingMaterial) return;
    if (!newMaterial.nombre.trim() || !newMaterial.unidad_medida_id) return;

    try {
      setSavingMaterial(true);
      await api.post('/material/', {
        nombre: newMaterial.nombre.toUpperCase().trim(),
        costo_base: newMaterial.costo_base ? parseFloat(newMaterial.costo_base) : 0.0,
        unidad_medida_id: parseInt(newMaterial.unidad_medida_id),
        stock_minimo: newMaterial.stock_minimo ? parseFloat(newMaterial.stock_minimo) : 8.0,
        activo: true,
        // Dimensiones de lámina (cm): solo si se llenan ambas → material laminar
        largo_cm: newMaterial.largo_cm ? parseFloat(newMaterial.largo_cm) : null,
        ancho_cm: newMaterial.ancho_cm ? parseFloat(newMaterial.ancho_cm) : null,
        categoria_inventario_id: newMaterial.categoria_inventario_id ? parseInt(newMaterial.categoria_inventario_id) : null,
        departamento: newMaterial.departamento || null,
      });

      setShowMaterialModal(false);
      setNewMaterial({ nombre: '', costo_base: '', unidad_medida_id: '', stock_minimo: '8', largo_cm: '', ancho_cm: '', categoria_inventario_id: '', departamento: null });
      setNewMaterialEsLamina(false);
      fetchInsumos();
      toast.success('Insumo registrado.');
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al crear el insumo.'));
    } finally {
      setSavingMaterial(false);
    }
  };

  // ---- Crear producto comprado para revender (REVENTA o PLÁSTICOS) ----
  const handleCreateProducto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProducto.nombre.trim()) return;
    // El rubro lo define la pestaña activa: Plásticos tiene tipo y categoría
    // propios, pero la mecánica (stock, costo, gasto de compra) es la de reventa.
    const esPlastico = tab === 'plasticos';
    const tipoRubro = esPlastico
      ? tiposProducto.find((t) => esNombrePlasticos(t.nombre))
      : undefined;
    const categoriasPlasticos = categoriasProducto.filter((c) => esNombrePlasticos(c.nombre));
    const categoriaRubro = esPlastico
      ? categoriasPlasticos.find((c) => String(c.id) === newProducto.linea)
      : undefined;
    if (esPlastico && (!tipoRubro || !categoriaRubro)) {
      toast.error(
        categoriasPlasticos.length === 0
          ? 'No se encontró el catálogo de PLÁSTICOS. Recarga la página e intenta de nuevo.'
          : 'Selecciona la línea del plástico (HOGAR / DURARESINA).'
      );
      return;
    }
    const pagoModal = parsePagoKey(newProducto.cuenta_pago_id);
    const prodMonedaNueva = parseInt(newProducto.moneda_id || String(MONEDA_BASE_ID)) || MONEDA_BASE_ID;
    const pagoMid = pagoModal.monedaId ?? prodMonedaNueva;
    const necesitaTasa = !!pagoModal.cuentaId && pagoMid !== prodMonedaNueva;
    const par = resolverParMonedas(codMonedaDe(prodMonedaNueva), codMonedaDe(pagoMid));
    if (
      necesitaTasa &&
      !(parseFloat(newProducto.tasa_pago || '0') > 0)
    ) {
      toast.error(
        `Indica la tasa de cambio: ${par.label}.`
      );
      return;
    }

    const costoBruto = parseFloat(newProducto.costo_base || '0') || 0;
    const pctDesc = parseFloat(newProducto.descuento_porcentaje || '0') || 0;
    const costoNeto = costoBruto > 0 && pctDesc > 0
      ? parseFloat((costoBruto * (1 - pctDesc / 100)).toFixed(2))
      : (costoBruto > 0 ? costoBruto : undefined);
    const precioVenta = parseFloat(newProducto.precio_venta || '0') || 0;
    const cantInicial = parseFloat(newProducto.cantidad_inicial || '0') || 0;
    // Si se clasifica como colchón, se marca para habilitar la pregunta del
    // plástico de regalo en Cotizaciones (mismo criterio del catálogo).
    const categoriaElegida = esPlastico
      ? undefined
      : categoriasProducto.find((c) => String(c.id) === newProducto.categoria_id);
    const esColchonNuevo = !!categoriaElegida
      && quitarAcentos(categoriaElegida.nombre).toUpperCase().includes('COLCHON');
    // "Fiar": entrada inicial sin cuenta de pago → cuenta por pagar con el
    // proveedor. Solo aplica si hay costo: sin costo no hay deuda que registrar.
    const fiando = cantInicial > 0 && !pagoModal.cuentaId && costoNeto !== undefined && costoNeto > 0;
    if (fiando && !newProducto.proveedor_nombre.trim()) {
      toast.error('Al fiar debes indicar el proveedor de la entrada inicial.');
      return;
    }
    const detalleDesc = costoBruto > 0 && pctDesc > 0
      ? `Descuento pronto pago/mayor: ${pctDesc}% (Lista: ${simboloPrecio}${fmtNumero(costoBruto, 2)} → Neto: ${simboloPrecio}${fmtNumero(costoNeto, 2)})`
      : '';

    try {
      setSavingProducto(true);
      const creado = await productosService.crearProducto({
        nombre: newProducto.nombre.toUpperCase().trim(),
        codigo: newProducto.codigo ? newProducto.codigo.trim() : undefined,
        tipo_producto_id: esPlastico ? tipoRubro!.id : 2, // 2 = Revendido
        descripcion: esPlastico ? 'Producto de plástico' : 'Producto de reventa',
        activo: true,
        // Un producto comprado no tiene dimensiones de mueble: se omiten (null en BD)
        ancho_base: undefined,
        largo_base: undefined,
        stock_minimo: newProducto.stock_minimo ? parseFloat(newProducto.stock_minimo) : 8.0,
        es_reventa: true,
        es_colchon: esColchonNuevo,
        // Precios de referencia en la moneda elegida (USD por defecto)
        moneda_id: parseInt(newProducto.moneda_id || '1') || 1,
        precio_costo_base: costoNeto,
        precio_venta_base: precioVenta > 0 ? precioVenta : undefined,
        // El rubro PLÁSTICOS se separa por categoría de inventario (pestaña propia)
        categoria_inventario_id: esPlastico
          ? categoriaRubro!.id
          : (newProducto.categoria_id ? parseInt(newProducto.categoria_id) : undefined),
      });
      // Foto de referencia (opcional): se sube y el servidor la optimiza
      if (fotoProducto && creado.id) {
        await subirAdjunto(fotoProducto, TIPO_ADJUNTO.PRODUCTO, creado.id);
        setFotoProducto(null);
        if (fotoProductoPreview) URL.revokeObjectURL(fotoProductoPreview);
        setFotoProductoPreview(null);
      }
      setShowProductoModal(false);
      setNewProducto({
        nombre: '',
        codigo: '',
        linea: '',
        categoria_id: '',
        costo_base: '',
        precio_venta: '',
        descuento_porcentaje: '',
        stock_minimo: '8',
        cantidad_inicial: '0',
        fecha: hoyVE(),
        cuenta_pago_id: '',
        proveedor_nombre: '',
        tasa_pago: '',
        moneda_id: idMonedaPorDefecto(),
      });

      // Entrada inicial al inventario: SOLO si el usuario escribió una
      // cantidad (un producto nuevo nace en stock 0). Si indica cuenta de
      // pago, se genera el egreso automático; si no, queda fiada al
      // proveedor y se registra la cuenta por pagar.
      if (cantInicial > 0 && creado.id) {
        const ubi = ubicaciones[0];
        if (ubi) {
          await inventarioService.crearMovimientoProducto({
            producto_id: creado.id,
            ubicacion_id: ubi.id,
            tipo: 'ENTRADA',
            cantidad: cantInicial,
            fecha: newProducto.fecha || hoyVE(),
            costo_unitario: costoNeto,
            pagado_desde_metodo_caja_id: pagoModal.cuentaId ?? undefined,
            moneda_pago_id: pagoModal.cuentaId ? (pagoModal.monedaId ?? undefined) : undefined,
            tasa_pago: pagoModal.cuentaId && parseFloat(newProducto.tasa_pago || '0') > 0 ? parseFloat(newProducto.tasa_pago) : undefined,
            proveedor_nombre: newProducto.proveedor_nombre.trim() || undefined,
            fiar: fiando || undefined,
            observaciones: [
              `Carga inicial de producto de ${esPlastico ? 'plástico' : 'reventa'}`,
              fiando ? `Fiado a ${newProducto.proveedor_nombre.trim()}` : '',
              detalleDesc,
            ].filter(Boolean).join(' · '),
          });
        }
      }
      fetchProductos();
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al crear el producto.'));
    } finally {
      setSavingProducto(false);
    }
  };

  // ---- Abrir panel de crudo (kardex + movimiento, misma UI que insumos) ----
  const refrescarKardexCrudo = async (id: number) => {
    try {
      setLoadingKardexCrudo(true);
      setKardexCrudo(await crudoService.getKardex(id));
    } catch (error) {
      console.error('Error fetching kardex crudo:', error);
    } finally {
      setLoadingKardexCrudo(false);
    }
  };

  const handleOpenCrudo = useCallback((c: Crudo) => {
    setSelectedCrudoId(c.id);
    setDetalleTabCrudo('movimiento');
    setMovCrudo({ tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', observaciones: '' });
    setEditCrudo({ nombre: c.nombre ?? '', ubicacion_id: c.ubicacion_id != null ? String(c.ubicacion_id) : '', activo: c.activo !== false });
    setFotoEditCrudo(null);
    if (fotoEditCrudoPreview) URL.revokeObjectURL(fotoEditCrudoPreview);
    setFotoEditCrudoPreview(null);
    refrescarKardexCrudo(c.id);
  }, [fotoEditCrudoPreview, refrescarKardexCrudo]);

  // Cerrar el modal de crudo con la tecla Escape
  useEffect(() => {
    if (!selectedCrudoId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedCrudoId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedCrudoId]);

  // ---- Guardar edición del crudo (tab EDITAR del modal) ----
  const handleSaveCrudo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCrudoId) return;
    if (!editCrudo.nombre.trim()) {
      toast.error('El nombre no puede quedar vacío.');
      return;
    }
    try {
      setSavingEditCrudo(true);
      await crudoService.actualizarCrudo(selectedCrudoId, {
        nombre: editCrudo.nombre.trim(),
        ubicacion_id: editCrudo.ubicacion_id ? parseInt(editCrudo.ubicacion_id) : undefined,
        activo: editCrudo.activo,
      });
      // Cambiar foto: se sube como nuevo adjunto CRUDO y pasa a ser la
      // visible (el backend muestra siempre la más reciente).
      if (fotoEditCrudo) {
        try {
          await subirAdjunto(fotoEditCrudo, TIPO_ADJUNTO.CRUDO, selectedCrudoId);
        } catch {
          toast.error('Ítem actualizado, pero no se pudo subir la foto.');
          fetchCrudo();
          return;
        }
        setFotoEditCrudo(null);
        if (fotoEditCrudoPreview) URL.revokeObjectURL(fotoEditCrudoPreview);
        setFotoEditCrudoPreview(null);
      }
      toast.success('Ítem en crudo actualizado.');
      fetchCrudo();
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al guardar el ítem.'));
    } finally {
      setSavingEditCrudo(false);
    }
  };

  // ---- Registrar movimiento de crudo (desde el panel) ----
  const handleRegisterMovementCrudo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCrudoId || !movCrudo.cantidad) return;
    try {
      setSavingMovCrudo(true);
      await crudoService.registrarMovimiento(selectedCrudoId, {
        tipo: movCrudo.tipo,
        cantidad: parseFloat(movCrudo.cantidad),
        observaciones: movCrudo.observaciones || undefined,
        fecha: movCrudo.fecha || hoyVE(),
      });
      setMovCrudo({ tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', observaciones: '' });
      await Promise.all([fetchCrudo(), refrescarKardexCrudo(selectedCrudoId)]);
      toast.success('Movimiento de crudo registrado.');
    } catch (error: any) {
      toast.error(error.response?.data?.detail || 'Error al registrar el movimiento.');
    } finally {
      setSavingMovCrudo(false);
    }
  };

  // ---- Abrir panel de material (kardex + edición + movimiento) ----
  const handleOpenMaterial = useCallback(async (mat: Material) => {
    if (cuentasPago.length === 0) void cargarCuentasPago();
    setSelectedMaterialId(mat.id);
    setDetalleTab('movimiento');
    setEditMaterial({
      nombre: mat.nombre,
      costo_base: mat.costo_base != null ? String(mat.costo_base) : '',
      stock_minimo: mat.stock_minimo != null ? String(mat.stock_minimo) : '8',
      largo_cm: mat.largo_cm != null ? String(mat.largo_cm) : '',
      ancho_cm: mat.ancho_cm != null ? String(mat.ancho_cm) : '',
      categoria_inventario_id: mat.categoria_inventario_id != null ? String(mat.categoria_inventario_id) : '',
      departamento: mat.departamento ?? null,
      unidad_medida_id: mat.unidad_medida_id != null ? String(mat.unidad_medida_id) : '',
    });
    setEditMaterialEsLamina(mat.largo_cm != null && mat.ancho_cm != null);
    // Unidades de uso: factor_base < 1 se muestra como "1 BASE = N unidad"
    // (más natural); factor >= 1 como "1 unidad = N BASE".
    setUnidadesUsoEdit(
      (mat.unidades_uso ?? []).map((u) => {
        const f = Number(u.factor_base);
        return f > 0 && f < 1
          ? { nombre: u.nombre, valor: String(Number((1 / f).toFixed(6))), invertida: false }
          : { nombre: u.nombre, valor: String(f), invertida: true };
      }),
    );
    setMovMaterial({ tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', costo_unitario: mat.costo_base ? String(mat.costo_base) : '', precio_moneda: '', moneda_precio_id: MONEDA_BASE_ID, tasa_precio: '', descuento_porcentaje: '', observaciones: '', pago_key: '', tasa_pago: '', llevada: '', proveedor_nombre: '', cliente_nombre: '', departamento: mat.departamento ?? '', recibido_por: '' });
    setPagosExtraMaterial([]);
    setMontoPrincipalMaterial('');
    try {
      setLoadingKardex(true);
      const data = await inventarioService.getKardex(mat.id);
      setKardex(data);
    } catch (error) {
      console.error('Error fetching kardex:', error);
    } finally {
      setLoadingKardex(false);
    }
  }, [cuentasPago.length, cargarCuentasPago]);

  // ---- Editar / anular una ENTRADA manual (stock + gasto + caja) ----
  const recargarKardexMaterial = async (materialId: number) => {
    try {
      setLoadingKardex(true);
      setKardex(await inventarioService.getKardex(materialId));
      setDetalleTab('historial');
    } catch (error) {
      console.error('Error al recargar el kardex:', error);
    } finally {
      setLoadingKardex(false);
    }
    await fetchInsumos();
  };

  const abrirEdicionMovimiento = async (mov: MovimientoResponse) => {
    setMovimientoEditando(mov);
    setPagosEdicion([]);
    setFormEditarMov({
      cantidad: String(mov.cantidad ?? ''),
      precio_moneda: mov.costo_unitario != null ? String(mov.costo_unitario) : '',
      moneda_precio_id: MONEDA_BASE_ID,
      tasa_precio: '',
      fecha: mov.fecha ? String(mov.fecha).slice(0, 10) : hoyVE(),
      proveedor_nombre: mov.proveedor_nombre ?? '',
      cliente_nombre: mov.cliente_nombre ?? '',
      departamento: mov.departamento ?? '',
      recibido_por: mov.recibido_por ?? '',
      observaciones: mov.observaciones ?? '',
      descuento_porcentaje: mov.descuento_porcentaje != null ? String(mov.descuento_porcentaje) : '',
      llevada_unidad: '',
      pago_key: '',
      tasa_pago: '',
      monto_principal: '',
      motivo_correccion: '',
    });
    setCargandoDetalleMov(true);
    try {
      const detalle = await inventarioService.getMovimientoDetalle(mov.id);
      const pagos = (detalle.pagos ?? []).map((p) => ({ ...p }));
      // Las entradas antiguas cobraban la llevada aparte. La corrección
      // precarga lo que REALMENTE salió de cada cuenta (compra + ese flete).
      if (detalle.pago_llevada) {
        const flete = detalle.pago_llevada;
        const mismoPago = pagos.find((p) =>
          p.metodo_caja_id === flete.metodo_caja_id && p.moneda_id === flete.moneda_id
          && Number(p.tasa_pago ?? 1) === Number(flete.tasa_pago ?? 1));
        if (mismoPago) {
          mismoPago.monto = Math.round((Number(mismoPago.monto) + Number(flete.monto)) * 100) / 100;
          mismoPago.monto_en_moneda_base = Number(mismoPago.monto_en_moneda_base) + Number(flete.monto_en_moneda_base);
        } else {
          pagos.push({ ...flete });
        }
      }
      const primero = pagos[0];
      const extras: PagoMixtoRow[] = pagos.slice(1).map((p) => ({
        key: `${p.metodo_caja_id}:${p.moneda_id}`,
        monto: String(p.monto),
        tasa: p.tasa_pago != null ? String(p.tasa_pago) : '',
        fecha: '',
      }));
      const descuentoEntrada = Number(detalle.descuento_porcentaje || 0);
      const precioNetoCop = Number(detalle.costo_unitario || 0);
      const precioListaCop = descuentoEntrada < 100
        ? precioNetoCop / (1 - descuentoEntrada / 100)
        : precioNetoCop;
      setPagosEdicion(extras);
      setFormEditarMov({
        cantidad: String(detalle.cantidad ?? ''),
        precio_moneda: detalle.costo_unitario != null ? String(precioListaCop) : '',
        moneda_precio_id: MONEDA_BASE_ID,
        tasa_precio: '',
        fecha: detalle.fecha ? String(detalle.fecha).slice(0, 10) : hoyVE(),
        proveedor_nombre: detalle.proveedor_nombre ?? '',
        cliente_nombre: detalle.cliente_nombre ?? '',
        departamento: detalle.departamento ?? '',
        recibido_por: detalle.recibido_por ?? '',
        observaciones: detalle.observaciones ?? '',
        descuento_porcentaje: detalle.descuento_porcentaje != null ? String(detalle.descuento_porcentaje) : '',
        llevada_unidad: detalle.llevada != null && Number(detalle.cantidad) > 0
          ? String(Number(detalle.llevada) / Number(detalle.cantidad))
          : '',
        pago_key: primero
          ? `${primero.metodo_caja_id}:${primero.moneda_id}`
          : (detalle.pagado_desde_metodo_caja_id
            ? `${detalle.pagado_desde_metodo_caja_id}:${detalle.moneda_pago_id ?? MONEDA_BASE_ID}`
            : ''),
        tasa_pago: primero && primero.moneda_id !== MONEDA_BASE_ID && primero.tasa_pago != null
          ? String(primero.tasa_pago)
          : (detalle.tasa_pago != null && detalle.moneda_pago_id !== MONEDA_BASE_ID
            ? String(detalle.tasa_pago)
            : ''),
        monto_principal: primero ? String(primero.monto) : '',
        motivo_correccion: '',
      });
    } catch (error) {
      toast.error(extractErrorMessage(error, 'No se pudieron cargar los pagos de la entrada.'));
      setMovimientoEditando(null);
      setFormEditarMov(null);
    } finally {
      setCargandoDetalleMov(false);
    }
  };

  const cerrarEdicionMovimiento = () => {
    if (guardandoEdicionMov) return;
    setMovimientoEditando(null);
    setFormEditarMov(null);
    setPagosEdicion([]);
    setCargandoDetalleMov(false);
  };

  const guardarEdicionMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movimientoEditando || !formEditarMov) return;
    const cantidad = Number(formEditarMov.cantidad);
    const precioDigitado = Number(formEditarMov.precio_moneda || '0');
    if (!Number.isFinite(cantidad) || cantidad <= 0) {
      toast.error('La cantidad debe ser mayor que cero.');
      return;
    }
    if (!Number.isFinite(precioDigitado) || precioDigitado < 0) {
      toast.error('El precio unitario no puede ser negativo.');
      return;
    }
    const descuento = Number(formEditarMov.descuento_porcentaje || '0') || 0;
    const tasaPrecio = Number(formEditarMov.tasa_precio || '0') || 0;
    if (formEditarMov.moneda_precio_id !== MONEDA_BASE_ID && precioDigitado > 0 && !(tasaPrecio > 0)) {
      toast.error(`Indica la tasa de cambio: 1 ${codMonedaDe(formEditarMov.moneda_precio_id)} = ? COP.`);
      return;
    }
    const precioBrutoCop = formEditarMov.moneda_precio_id === MONEDA_BASE_ID
      ? precioDigitado
      : precioDigitado * tasaPrecio;
    const costoNetoCop = Math.round(Math.max(0, precioBrutoCop * (1 - descuento / 100)) * 100) / 100;
    const llevadaUnidad = Number(formEditarMov.llevada_unidad || '0') || 0;
    const totalCompra = Math.round(cantidad * costoNetoCop * 100) / 100;
    const llevadaTotal = Math.round(llevadaUnidad * cantidad * 100) / 100;
    const totalConFlete = Math.round((totalCompra + llevadaTotal) * 100) / 100;
    const { cuentaId, monedaId } = parsePagoKey(formEditarMov.pago_key);
    const pagoCod = codMonedaDe(monedaId);
    const tasaPago = Number(formEditarMov.tasa_pago || '0') || 0;

    const payload: MovimientoUpdate = {
      cantidad,
      costo_unitario: costoNetoCop,
      fecha: formEditarMov.fecha || hoyVE(),
      proveedor_nombre: formEditarMov.proveedor_nombre.trim() || null,
      cliente_nombre: formEditarMov.cliente_nombre.trim() || null,
      departamento: formEditarMov.departamento || null,
      recibido_por: formEditarMov.recibido_por.trim() || null,
      observaciones: formEditarMov.observaciones.trim() || null,
      descuento_porcentaje: descuento > 0 ? descuento : null,
      llevada: llevadaTotal,
      motivo_correccion: formEditarMov.motivo_correccion.trim() || undefined,
      pagos_incluyen_llevada: true,
    };

    if (totalConFlete <= 0) {
      payload.fiar = false;
      payload.pagos = [];
      payload.pagado_desde_metodo_caja_id = null;
    } else if (!cuentaId) {
      // Sin cuenta: si hay costo, la regla del formulario es que queda fiada.
      payload.fiar = true;
      payload.pagos = null;
    } else {
      if (pagoCod !== 'COP' && !(tasaPago > 0)) {
        toast.error(`Indica la tasa de cambio: 1 ${pagoCod} = ? COP.`);
        return;
      }
      const cuentasEditor = cuentasPago.map((c) => ({
        key: c.key,
        label: c.nombre,
        monedaId: c.monedaId ?? 1,
        codigo: c.codigo,
      }));
      let pagosPayload: NonNullable<MovimientoUpdate['pagos']> = [];
      let montoPrincipal = 0;
      if (pagosEdicion.length > 0) {
        if (!pagosCompletos(pagosEdicion, cuentasEditor, 'COP')) {
          toast.error('Completa los pagos extra: cuenta, monto y tasa si su moneda no es COP.');
          return;
        }
        montoPrincipal = Number(formEditarMov.monto_principal || '0') || 0;
        if (!(montoPrincipal > 0)) {
          toast.error('Indica cuánto sale de la cuenta principal.');
          return;
        }
        const equivPrincipal = pagoCod === 'COP'
          ? montoPrincipal
          : convertirMonedaHumana(montoPrincipal, pagoCod, 'COP', tasaPago);
        const equivExtras = equivalenteTotal(pagosEdicion, cuentasEditor, 'COP');
        const tolerancia = toleranciaPagos([
          { key: formEditarMov.pago_key, tasa: formEditarMov.tasa_pago }, ...pagosEdicion,
        ], cuentasEditor, 'COP');
        if (Math.abs(equivPrincipal + equivExtras - totalConFlete) > tolerancia) {
          toast.error(
            `Los pagos suman $${(equivPrincipal + equivExtras).toLocaleString('es-CO')} COP y la compra con flete es $${totalConFlete.toLocaleString('es-CO')} COP. Ajusta los montos.`,
          );
          return;
        }
      } else {
        montoPrincipal = pagoCod === 'COP'
          ? totalConFlete
          : convertirMonedaHumana(totalConFlete, 'COP', pagoCod, tasaPago);
      }
      if (!(montoPrincipal > 0) && totalCompra > 0) {
        toast.error('El monto de la cuenta principal no puede quedar en cero.');
        return;
      }
      pagosPayload = [{
        metodo_caja_id: cuentaId,
        moneda_id: monedaId ?? MONEDA_BASE_ID,
        monto: Math.round(montoPrincipal * 100) / 100,
        ...(pagoCod !== 'COP' ? { tasa_pago: tasaPago } : {}),
      }];
      for (const fila of pagosEdicion) {
        const pagoFila = parsePagoKey(fila.key);
        if (!pagoFila.cuentaId) continue;
        const codFila = codMonedaDe(pagoFila.monedaId);
        pagosPayload.push({
          metodo_caja_id: pagoFila.cuentaId,
          moneda_id: pagoFila.monedaId ?? MONEDA_BASE_ID,
          monto: Number(fila.monto),
          ...(codFila !== 'COP' ? { tasa_pago: Number(fila.tasa) || 0 } : {}),
        });
      }
      payload.fiar = false;
      payload.pagos = pagosPayload;
    }

    try {
      setGuardandoEdicionMov(true);
      await inventarioService.actualizarMovimiento(movimientoEditando.id, payload);
      toast.success('Entrada actualizada: stock, gasto y caja quedaron cuadrados.');
      const materialId = movimientoEditando.material_id;
      setMovimientoEditando(null);
      setFormEditarMov(null);
      setPagosEdicion([]);
      await recargarKardexMaterial(materialId);
    } catch (error) {
      toast.error(extractErrorMessage(error, 'Error al actualizar la entrada.'));
    } finally {
      setGuardandoEdicionMov(false);
    }
  };

  const abrirAnulacionMovimiento = (mov: MovimientoResponse) => {
    setMovimientoAnulando(mov);
    setMotivoAnulacion('');
  };

  const confirmarAnulacionMovimiento = async () => {
    if (!movimientoAnulando) return;
    try {
      setAnulandoMov(true);
      await inventarioService.anularMovimiento(
        movimientoAnulando.id,
        motivoAnulacion.trim() || undefined,
      );
      toast.success('Entrada anulada: se devolvió el stock y se eliminó el gasto/salida de caja.');
      const materialId = movimientoAnulando.material_id;
      setMovimientoAnulando(null);
      setMotivoAnulacion('');
      await recargarKardexMaterial(materialId);
    } catch (error) {
      toast.error(extractErrorMessage(error, 'Error al anular la entrada.'));
    } finally {
      setAnulandoMov(false);
    }
  };

  // ---- Guardar edición del insumo ----
  const handleSaveMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMaterialId) return;
    // Validar unidades de uso antes de tocar la BD.
    const filasUnidades: { nombre: string; factor_base: number }[] = [];
    for (const [i, f] of unidadesUsoEdit.entries()) {
      const nombre = f.nombre.trim().toUpperCase();
      const n = parseFloat((f.valor || '').replace(',', '.'));
      if (!nombre && !f.valor) continue;
      if (!nombre) {
        toast.error(`Unidad de uso ${i + 1}: escribe el nombre (GALÓN, PISTOLADA, LITRO…).`);
        return;
      }
      if (!(n > 0)) {
        toast.error(`Unidad de uso ${i + 1}: la equivalencia debe ser mayor a 0.`);
        return;
      }
      filasUnidades.push({ nombre, factor_base: f.invertida ? n : 1 / n });
    }
    try {
      setSavingEdit(true);
      await api.put(`/material/${selectedMaterialId}`, {
        nombre: editMaterial.nombre.toUpperCase().trim(),
        costo_base: editMaterial.costo_base ? parseFloat(editMaterial.costo_base) : 0.0,
        stock_minimo: editMaterial.stock_minimo ? parseFloat(editMaterial.stock_minimo) : 8.0,
        largo_cm: editMaterial.largo_cm ? parseFloat(editMaterial.largo_cm) : null,
        ancho_cm: editMaterial.ancho_cm ? parseFloat(editMaterial.ancho_cm) : null,
        categoria_inventario_id: editMaterial.categoria_inventario_id ? parseInt(editMaterial.categoria_inventario_id) : null,
        departamento: editMaterial.departamento || null,
        // Unidad BASE (la de compra): se puede corregir (ej. COLBÓN = Cuñete).
        ...(editMaterial.unidad_medida_id ? { unidad_medida_id: parseInt(editMaterial.unidad_medida_id) } : {}),
      });
      await productosService.reemplazarUnidadesUso(
        selectedMaterialId,
        filasUnidades.map((u) => ({ nombre: u.nombre, factor_base: u.factor_base })),
      );
      toast.success('Insumo actualizado.');
      fetchInsumos();
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al guardar el insumo.'));
    } finally {
      setSavingEdit(false);
    }
  };

  // ---- Eliminar un insumo sin stock (con confirmación) ----
  const handleDeleteMaterial = async () => {
    if (!selectedMaterialId || !materialSeleccionado) return;
    const stock = insumoStock(materialSeleccionado).c;
    if (Math.abs(stock) > 1e-9) {
      toast.error(`No se puede eliminar: todavía tiene ${stock.toLocaleString('es-ES')} en stock.`);
      return;
    }
    if (!window.confirm(
      `¿Eliminar el insumo "${materialSeleccionado.nombre}"?\n\n` +
      `Solo se puede si tiene stock 0. Si tiene historial de compras/movimientos, ` +
      `se ocultará del catálogo pero el historial queda intacto.`
    )) return;
    try {
      setDeletingMaterial(true);
      await productosService.eliminarMaterial(selectedMaterialId);
      setSelectedMaterialId(null);
      fetchInsumos();
      toast.success('Insumo eliminado.');
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'No se pudo eliminar el insumo.'));
    } finally {
      setDeletingMaterial(false);
    }
  };

  // Cerrar el modal de detalle con la tecla Escape
  useEffect(() => {
    if (!selectedMaterialId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedMaterialId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedMaterialId]);

  // ---- Registrar movimiento de material (desde el panel) ----
  const handleRegisterMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMaterialId || !movMaterial.cantidad) return;

    const esEntrada = movMaterial.tipo === 'ENTRADA' || movMaterial.tipo === 'DEVOLUCION';
    const pago = esEntrada ? parsePagoKey(movMaterial.pago_key) : { cuentaId: null, monedaId: null };
    const tasaNum = parseFloat(movMaterial.tasa_pago || '0');
    if (pago.cuentaId && pago.monedaId !== MONEDA_BASE_ID && !(tasaNum > 0)) {
      const par = resolverParMonedas('COP', codMonedaDe(pago.monedaId));
      toast.error(`Indica la tasa de cambio: ${par.label}.`);
      return;
    }
    // La moneda del precio no depende de qué cuenta(s) se usaron para pagar.
    const precioEnMoneda = esEntrada ? parseFloat(movMaterial.precio_moneda || '0') || 0 : 0;
    const tasaPrecio = Number(movMaterial.tasa_precio) || 0;
    if (esEntrada && movMaterial.moneda_precio_id !== MONEDA_BASE_ID && precioEnMoneda > 0 && !(tasaPrecio > 0)) {
      toast.error(`Indica la tasa del precio: 1 ${codMonedaDe(movMaterial.moneda_precio_id)} = ? COP.`);
      return;
    }
    const costoBruto = esEntrada && precioEnMoneda > 0 && tasaPrecio > 0
      ? parseFloat((precioEnMoneda * tasaPrecio).toFixed(2))
      : (esEntrada && movMaterial.costo_unitario && parseFloat(movMaterial.costo_unitario) > 0 ? parseFloat(movMaterial.costo_unitario) : undefined);
    const pctDesc = esEntrada && movMaterial.descuento_porcentaje ? parseFloat(movMaterial.descuento_porcentaje) : 0;
    const costoNeto = costoBruto !== undefined && pctDesc > 0
      ? parseFloat((costoBruto * (1 - pctDesc / 100)).toFixed(2))
      : costoBruto;
    // "Fiar": entrada sin cuenta de pago → la deuda queda registrada con el
    // proveedor (obligatorio). Solo si hay costo: una entrada sin costo es
    // una carga de stock y no genera deuda.
    const fiando = movMaterial.tipo === 'ENTRADA' && !pago.cuentaId && costoNeto !== undefined && costoNeto > 0;
    if (fiando && !movMaterial.proveedor_nombre) {
      toast.error('Al fiar debes indicar el proveedor (campo Proveedor del movimiento).');
      return;
    }
    const notaDesc = costoBruto !== undefined && pctDesc > 0
      ? `Descuento pronto pago/mayor: ${pctDesc}% (Lista: $${costoBruto.toLocaleString('es-CO')} → Neto: $${costoNeto?.toLocaleString('es-CO')})`
      : '';
    // "La llevada" se captura POR UNIDAD (flete unitario); el backend la guarda
    // como TOTAL del movimiento (gasto, deuda y costo real dependen de eso).
    const cantMov = parseFloat(movMaterial.cantidad || '0') || 0;
    const llevadaUnidad = esEntrada && movMaterial.llevada ? parseFloat(movMaterial.llevada) || 0 : 0;
    const llevadaTotal = llevadaUnidad > 0 && cantMov > 0
      ? parseFloat((llevadaUnidad * cantMov).toFixed(2))
      : undefined;

    // Pagos explícitos: cada cuenta cubre SOLO su importe; incluyen el flete.
    const cuentasEditor = cuentasPago.map((c) => ({ key: c.key, label: c.nombre, monedaId: c.monedaId ?? 1, codigo: c.codigo }));
    const filasExtraMaterial = esEntrada && pago.cuentaId
      ? pagosExtraMaterial
      : [];
    const totalMaterial = Math.round(((costoNeto ?? 0) * cantMov + (llevadaTotal ?? 0)) * 100) / 100;
    let pagosMaterial: { metodo_caja_id: number; moneda_id: number; monto: number; tasa_pago?: number }[] | undefined;
    if (filasExtraMaterial.length > 0) {
      if (!pagosCompletos(filasExtraMaterial, cuentasEditor, 'COP')) {
        toast.error('Completa los pagos extra: cuenta, monto y tasa si su moneda no es COP.');
        return;
      }
      const equivExtra = equivalenteTotal(filasExtraMaterial, cuentasEditor, 'COP');
      const pagoCod = codMonedaDe(pago.monedaId);
      const principalNum = parseFloat(montoPrincipalMaterial || '0') || 0;
      if (!(principalNum > 0)) {
        toast.error('Indica cuánto sale de la cuenta principal para dividir el pago.');
        return;
      }
      const equivPrincipal = (pago.monedaId ?? MONEDA_BASE_ID) === MONEDA_BASE_ID
        ? principalNum
        : (tasaNum > 0 ? convertirMonedaHumana(principalNum, pagoCod, 'COP', tasaNum) : 0);
      if (equivPrincipal <= 0) {
        toast.error('Falta la tasa de la cuenta principal para calcular su parte.');
        return;
      }
      const totalPagado = Math.round((equivPrincipal + equivExtra) * 100) / 100;
      const tolerancia = toleranciaPagos([
        { key: movMaterial.pago_key, tasa: movMaterial.tasa_pago }, ...filasExtraMaterial,
      ], cuentasEditor, 'COP');
      if (Math.abs(totalPagado - totalMaterial) > tolerancia) {
        const dif = Math.round((totalMaterial - totalPagado) * 100) / 100;
        toast.error(dif > 0
          ? `Faltan $${dif.toLocaleString('es-CO')} COP para cuadrar la compra con flete (pagado ${totalPagado.toLocaleString('es-CO')} de ${totalMaterial.toLocaleString('es-CO')}).`
          : `Sobran $${Math.abs(dif).toLocaleString('es-CO')} COP: pagado ${totalPagado.toLocaleString('es-CO')} de ${totalMaterial.toLocaleString('es-CO')}.`);
        return;
      }
      pagosMaterial = [
        {
          metodo_caja_id: pago.cuentaId as number,
          moneda_id: pago.monedaId ?? MONEDA_BASE_ID,
          monto: principalNum,
          tasa_pago: (pago.monedaId ?? MONEDA_BASE_ID) !== MONEDA_BASE_ID ? tasaNum : undefined,
        },
        ...filasExtraMaterial.map((r) => {
          const c = parsePagoKey(r.key);
          return {
            metodo_caja_id: c.cuentaId as number,
            moneda_id: c.monedaId ?? MONEDA_BASE_ID,
            monto: Number(r.monto),
            tasa_pago: (c.monedaId ?? MONEDA_BASE_ID) !== MONEDA_BASE_ID ? Number(r.tasa) : undefined,
          };
        }),
      ];
    }

    try {
      setSavingMov(true);
      await inventarioService.crearMovimiento({
        material_id: selectedMaterialId,
        // Sin ubicación: el backend usa el depósito principal (el formulario
        // ya no pide almacén — la organización es por departamentos).
        tipo: movMaterial.tipo as any,
        cantidad: parseFloat(movMaterial.cantidad),
        fecha: movMaterial.fecha || hoyVE(),
        costo_unitario: costoNeto,
        pagado_desde_metodo_caja_id: esEntrada && pago.cuentaId ? pago.cuentaId : undefined,
        moneda_pago_id: esEntrada && pago.cuentaId ? pago.monedaId ?? undefined : undefined,
        tasa_pago: esEntrada && pago.cuentaId && pago.monedaId !== MONEDA_BASE_ID ? tasaNum : undefined,
        // Compra pagada de dos maneras: un gasto/salida por cuenta.
        pagos: pagosMaterial,
        pagos_incluyen_llevada: true,
        // "La llevada": flete/aduana por unidad → se envía el total × cantidad
        llevada: llevadaTotal,
        descuento_porcentaje: pctDesc > 0 ? pctDesc : undefined,
        proveedor_nombre: esEntrada && movMaterial.proveedor_nombre ? movMaterial.proveedor_nombre.trim() : undefined,
        cliente_nombre: esEntrada && movMaterial.cliente_nombre ? movMaterial.cliente_nombre.trim() : undefined,
        // Zona del taller a la que va la compra y quién la trajo (solo ENTRADA)
        departamento: movMaterial.tipo === 'ENTRADA' && movMaterial.departamento ? movMaterial.departamento : undefined,
        recibido_por: movMaterial.tipo === 'ENTRADA' && movMaterial.recibido_por ? movMaterial.recibido_por.trim() : undefined,
        fiar: fiando || undefined,
        observaciones: [movMaterial.observaciones, notaDesc].filter(Boolean).join(' · ') || undefined,
      });

      setMovMaterial({ tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', costo_unitario: '', precio_moneda: '', moneda_precio_id: MONEDA_BASE_ID, tasa_precio: '', descuento_porcentaje: '', observaciones: '', pago_key: '', tasa_pago: '', llevada: '', proveedor_nombre: '', cliente_nombre: '', departamento: '', recibido_por: '' });
      setPagosExtraMaterial([]);
      setMontoPrincipalMaterial('');
      fetchInsumos();
      const mat = materiales.find(m => m.id === selectedMaterialId);
      if (mat) handleOpenMaterial(mat);
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al registrar el movimiento.'));
    } finally {
      setSavingMov(false);
    }
  };

  // ---- Kardex de producto (compartido por tabs reventa y exhibición) ----
  const refrescarKardexProducto = useCallback(async (id: number) => {
    try {
      setLoadingKardexProducto(true);
      const data = await inventarioService.getKardexProducto(id);
      setKardexProducto(data);
    } catch (error) {
      console.error('Error fetching product kardex:', error);
    } finally {
      setLoadingKardexProducto(false);
    }
  }, []);

  // ---- Abrir panel de producto ----
  const handleOpenProducto = useCallback((p: { id: number }) => {
    if (cuentasPago.length === 0) void cargarCuentasPago();
    setSelectedProductoId(p.id);
    setDetalleTabProducto('movimiento');
    const prod = productosTodos.find(x => x.id === p.id) ?? productosExh.find(x => x.id === p.id) ?? productos.find(x => x.id === p.id);
    setEditProducto({
      nombre: prod?.nombre ?? '',
      codigo: prod?.codigo ?? '',
      precio_venta_base: prod?.precio_venta_base != null ? String(prod.precio_venta_base) : '',
      precio_costo_base: prod?.precio_costo_base != null ? String(prod.precio_costo_base) : '',
      stock_minimo: prod?.stock_minimo != null ? String(prod.stock_minimo) : '8',
      categoria_inventario_id: (prod as any)?.categoria_inventario_id != null ? String((prod as any).categoria_inventario_id) : '',
    });
    // En exhibición, el movimiento típico es ENTRADA a la ubicación de exhibición.
    const ubiExh = tab === 'exhibicion' ? ubicaciones.find(u => esNombreExhibicion(u.nombre)) : undefined;
    setMovProducto({ ubicacion_id: ubiExh ? String(ubiExh.id) : '', tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', costo_unitario: '', descuento_porcentaje: '', pagado_desde_metodo_caja_id: '', moneda_pago_id: '', tasa_pago: '', observaciones: '', llevada: '', proveedor_nombre: '', cliente_nombre: '' });
    setPagosExtraProducto([]);
    setMontoPrincipalProducto('');
    refrescarKardexProducto(p.id);
  }, [cuentasPago.length, cargarCuentasPago, productosTodos, productosExh, productos, tab, ubicaciones, refrescarKardexProducto]);

  // Cerrar el modal de producto con la tecla Escape
  useEffect(() => {
    if (!selectedProductoId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedProductoId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedProductoId]);

  // ---- Guardar edición del producto (tab EDITAR del modal) ----
  const handleSaveProducto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProductoId) return;
    if (!editProducto.nombre.trim()) {
      toast.error('El nombre no puede quedar vacío.');
      return;
    }
    try {
      setSavingEditProd(true);
      await productosService.actualizarProducto(selectedProductoId, {
        nombre: editProducto.nombre.toUpperCase().trim(),
        codigo: editProducto.codigo.trim().toUpperCase() || undefined,
        precio_venta_base: editProducto.precio_venta_base ? parseFloat(editProducto.precio_venta_base) : undefined,
        precio_costo_base: editProducto.precio_costo_base ? parseFloat(editProducto.precio_costo_base) : undefined,
        stock_minimo: editProducto.stock_minimo ? parseFloat(editProducto.stock_minimo) : undefined,
        categoria_inventario_id: editProducto.categoria_inventario_id ? parseInt(editProducto.categoria_inventario_id) : null,
      } as any);
      toast.success('Producto actualizado.');
      fetchProductos();
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al guardar el producto.'));
    } finally {
      setSavingEditProd(false);
    }
  };

  // ---- Registrar movimiento de producto (desde el panel) ----
  // En exhibición el formulario ni se muestra (nada de entradas manuales).
  const handleRegisterMovementProducto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProductoId || !movProducto.ubicacion_id || !movProducto.cantidad) return;

    const esEntrada = movProducto.tipo === 'ENTRADA' || movProducto.tipo === 'DEVOLUCION';
    const pago = esEntrada ? parsePagoKey(movProducto.pagado_desde_metodo_caja_id) : { cuentaId: null as number | null, monedaId: null as number | null };
    const refMid = Number(productoSeleccionado?.moneda_id ?? MONEDA_BASE_ID);
    const pagoMid = pago.monedaId ?? refMid;
    const tasaNum = parseFloat(movProducto.tasa_pago || '0');
    if (pago.cuentaId && pagoMid !== refMid && !(tasaNum > 0)) {
      const par = resolverParMonedas(codMonedaDe(refMid), codMonedaDe(pagoMid));
      toast.error(`Indica la tasa de cambio: ${par.label}.`);
      return;
    }

    const costoBruto = esEntrada && movProducto.costo_unitario && parseFloat(movProducto.costo_unitario) > 0 ? parseFloat(movProducto.costo_unitario) : undefined;
    const pctDesc = esEntrada && movProducto.descuento_porcentaje ? parseFloat(movProducto.descuento_porcentaje) : 0;
    const costoNeto = costoBruto !== undefined && pctDesc > 0
      ? parseFloat((costoBruto * (1 - pctDesc / 100)).toFixed(2))
      : costoBruto;
    // "Fiar": ENTRADA sin cuenta de pago → la deuda queda registrada con el
    // proveedor (obligatorio). Solo si hay costo: sin costo la entrada es una
    // carga de stock y no hay deuda que registrar.
    const fiandoProd = movProducto.tipo === 'ENTRADA' && !pago.cuentaId && costoNeto !== undefined && costoNeto > 0;
    if (fiandoProd && !movProducto.proveedor_nombre) {
      toast.error('Al fiar debes indicar el proveedor (campo Proveedor del movimiento).');
      return;
    }
    const notaDesc = costoBruto !== undefined && pctDesc > 0
      ? `Descuento pronto pago/mayor: ${pctDesc}% (Lista: ${codMonedaDe(productoSeleccionado?.moneda_id)} ${costoBruto.toLocaleString('es-CO')} → Neto: ${costoNeto?.toLocaleString('es-CO')})`
      : '';

    // Pagos explícitos, incluido flete, en la moneda del producto.
    const refCod = codMonedaDe(refMid);
    const cuentasEditor = cuentasPago.map((c) => ({ key: c.key, label: c.nombre, monedaId: c.monedaId ?? 1, codigo: c.codigo }));
    const filasExtraProducto = esEntrada && pago.cuentaId
      ? pagosExtraProducto
      : [];
    const cantProd = parseFloat(movProducto.cantidad || '0') || 0;
    const totalRefProd = Math.round(((costoNeto ?? 0) * cantProd + (Number(movProducto.llevada) || 0)) * 100) / 100;
    let pagosProducto: { metodo_caja_id: number; moneda_id: number; monto: number; tasa_pago?: number }[] | undefined;
    if (filasExtraProducto.length > 0) {
      if (!pagosCompletos(filasExtraProducto, cuentasEditor, refCod)) {
        toast.error(`Completa los pagos extra: cuenta, monto y tasa si su moneda no es ${refCod}.`);
        return;
      }
      const equivExtra = equivalenteTotal(filasExtraProducto, cuentasEditor, refCod);
      const pagoCod = codMonedaDe(pagoMid);
      const principalNum = parseFloat(montoPrincipalProducto || '0') || 0;
      if (!(principalNum > 0)) {
        toast.error('Indica cuánto sale de la cuenta principal para dividir el pago.');
        return;
      }
      const equivPrincipal = pagoMid === refMid
        ? principalNum
        : (tasaNum > 0 ? convertirMonedaHumana(principalNum, pagoCod, refCod, tasaNum) : 0);
      if (equivPrincipal <= 0) {
        toast.error('Falta la tasa de la cuenta principal para calcular su parte.');
        return;
      }
      const totalPagado = Math.round((equivPrincipal + equivExtra) * 100) / 100;
      const tolerancia = toleranciaPagos([
        { key: movProducto.pagado_desde_metodo_caja_id, tasa: movProducto.tasa_pago }, ...filasExtraProducto,
      ], cuentasEditor, refCod);
      if (Math.abs(totalPagado - totalRefProd) > tolerancia) {
        const dif = Math.round((totalRefProd - totalPagado) * 100) / 100;
        toast.error(dif > 0
          ? `Faltan ${dif.toLocaleString('es-CO')} ${refCod} para cuadrar la compra.`
          : `Sobran ${Math.abs(dif).toLocaleString('es-CO')} ${refCod} — ajusta los montos.`);
        return;
      }
      pagosProducto = [
        {
          metodo_caja_id: pago.cuentaId as number,
          moneda_id: pagoMid,
          monto: principalNum,
          tasa_pago: pagoMid !== refMid ? tasaNum : undefined,
        },
        ...filasExtraProducto.map((r) => {
          const c = parsePagoKey(r.key);
          return {
            metodo_caja_id: c.cuentaId as number,
            moneda_id: c.monedaId ?? MONEDA_BASE_ID,
            monto: Number(r.monto),
            tasa_pago: (c.monedaId ?? MONEDA_BASE_ID) !== refMid ? Number(r.tasa) : undefined,
          };
        }),
      ];
    }

    try {
      setSavingMovProd(true);
      await inventarioService.crearMovimientoProducto({
        producto_id: selectedProductoId,
        ubicacion_id: parseInt(movProducto.ubicacion_id),
        tipo: movProducto.tipo as any,
        cantidad: parseFloat(movProducto.cantidad),
        fecha: movProducto.fecha || hoyVE(),
        costo_unitario: costoNeto,
        pagado_desde_metodo_caja_id:
          movProducto.tipo === 'ENTRADA' && pago.cuentaId ? pago.cuentaId : undefined,
        moneda_pago_id:
          movProducto.tipo === 'ENTRADA' && pago.cuentaId ? (pago.monedaId ?? undefined) : undefined,
        tasa_pago:
          movProducto.tipo === 'ENTRADA' && pago.cuentaId && tasaNum > 0 ? tasaNum : undefined,
        // Compra pagada de dos maneras (plásticos/reventa).
        pagos: pagosProducto,
        pagos_incluyen_llevada: true,
        // "La llevada": flete/aduana (solo en compras de contado)
        llevada: movProducto.tipo === 'ENTRADA' && movProducto.llevada ? parseFloat(movProducto.llevada) : undefined,
        descuento_porcentaje: pctDesc > 0 ? pctDesc : undefined,
        proveedor_nombre: movProducto.tipo === 'ENTRADA' && movProducto.proveedor_nombre ? movProducto.proveedor_nombre.trim() : undefined,
        cliente_nombre: movProducto.tipo === 'ENTRADA' && movProducto.cliente_nombre ? movProducto.cliente_nombre.trim() : undefined,
        fiar: fiandoProd || undefined,
        observaciones: [movProducto.observaciones, notaDesc].filter(Boolean).join(' · ') || undefined,
      });

      setMovProducto({ ubicacion_id: '', tipo: 'ENTRADA', fecha: hoyVE(), cantidad: '', costo_unitario: '', descuento_porcentaje: '', pagado_desde_metodo_caja_id: '', moneda_pago_id: '', tasa_pago: '', observaciones: '', llevada: '', proveedor_nombre: '', cliente_nombre: '' });
      setPagosExtraProducto([]);
      setMontoPrincipalProducto('');
      fetchProductos();
      refrescarKardexProducto(selectedProductoId);
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al registrar el movimiento.'));
    } finally {
      setSavingMovProd(false);
    }
  };

  // ---- Nueva Pieza de Exhibición: nombre + precio venta + costo (sin entradas) ----
  // La pieza es única: se vende por el cotizador con su costo y al venderse
  // se da de baja sola. Nada de entradas manuales de inventario.
  const handleCreatePieza = async (e: React.FormEvent) => {
    e.preventDefault();
    const nombre = newPieza.nombre.trim();
    if (!nombre) {
      toast.error('Escribe el nombre de la pieza.');
      return;
    }
    const precioUsd = parseFloat(newPieza.precio_usd || '0');
    if (!(precioUsd > 0)) {
      toast.error('Indica el precio de venta de la pieza en dólares.');
      return;
    }
    const costoUsd = parseFloat(newPieza.costo_usd || '0');
    if (!(costoUsd > 0)) {
      toast.error('Indica cuánto costó producir la pieza (costo en dólares).');
      return;
    }
    if (tiposProducto.length === 0) {
      toast.error('Aún no cargan los tipos de producto. Espera unos segundos y reintenta.');
      return;
    }
    const idTipo = tiposProducto.find(t => quitarAcentos(t.nombre).toUpperCase().includes('PIEZA UNICA'))?.id;
    if (!idTipo) {
      toast.error('No existe el tipo de producto "PIEZA ÚNICA". Ejecuta las migraciones de Alembic.');
      return;
    }
    // La pieza manual no toca inventario (sin entradas): no exige ubicación.
    const usd = monedas.find(m => m.codigo === 'USD');
    setSavingPieza(true);
    try {
      const creado = await productosService.crearProducto({
        nombre: nombre.toUpperCase().trim(),
        tipo_producto_id: idTipo,
        descripcion: 'Pieza de exhibición',
        activo: true,
        // Pieza única de muestra: sin mínimo, no revende, precio en USD
        stock_minimo: 0,
        es_reventa: false,
        es_exhibicion: true,
        moneda_id: usd?.id ?? 1,
        // Venta: lo que se pide al cliente. Costo: lo que costó producirla
        // (antes se guardaba el precio de venta como costo).
        precio_costo_base: costoUsd,
        precio_venta_base: precioUsd,
      });
      if (fotoPieza && creado.id) {
        await subirAdjunto(fotoPieza, TIPO_ADJUNTO.PRODUCTO, creado.id);
      }
      setShowPiezaModal(false);
      setNewPieza({ nombre: '', precio_usd: '', costo_usd: '' });
      setFotoPieza(null);
      if (fotoPiezaPreview) URL.revokeObjectURL(fotoPiezaPreview);
      setFotoPiezaPreview(null);
      toast.success('Pieza de exhibición registrada.');
      fetchProductos();
    } catch (error: any) {
      console.error('[Nueva Pieza] fallo al crear:', error);
      toast.error(extractErrorMessage(error, 'Error al crear la pieza.'));
    } finally {
      setSavingPieza(false);
    }
  };

  // ---- Orden de Producción de la pieza (fabricación real) ----
  const handleProducirPieza = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!producirPieza) return;
    setSavingProducir(true);
    try {
      const orden = await produccionService.crearOrden({
        estado: 'PENDIENTE',
        es_stock: true,
        producto_id: producirPieza.producto_id,
        fecha_inicio: hoyVE(),
      });
      setProducirPieza(null);
      toast.success(`Orden #${orden.id} creada. Gestiona sus etapas en Producción.`);
      navigate('/produccion');
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al crear la orden de producción.'));
    } finally {
      setSavingProducir(false);
    }
  };

  // ---- Retrabajo de la pieza (retoque sobre un mueble ya fabricado) ----
  const abrirRetrabajoModal = (p: { id: number; nombre: string }) => {
    setRetrabajarPieza({ producto_id: p.id, nombre: p.nombre });
    setRetrabajoForm({ motivo: '', cliente: '' });
  };

  const handleRetrabajarPieza = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!retrabajarPieza) return;
    setSavingRetrabajo(true);
    try {
      const orden = await produccionService.crearRetrabajo({
        producto_id: retrabajarPieza.producto_id,
        motivo: retrabajoForm.motivo.trim() || undefined,
        cliente_nombre: retrabajoForm.cliente.trim() || undefined,
      });
      setRetrabajarPieza(null);
      toast.success(`Retrabajo #${orden.id} abierto: la pieza salió del showroom y vuelve al finalizar en Producción.`);
      fetchProductos();
      fetchRetrabajos();
      navigate('/produccion');
    } catch (error: any) {
      toast.error(extractErrorMessage(error, 'Error al abrir el retrabajo.'));
    } finally {
      setSavingRetrabajo(false);
    }
  };

  /** Retrabajo abierto (si lo hay) de una pieza del showroom. */
  const retrabajoDePieza = (productoId: number) =>
    retrabajosAbiertos.find((r) => r.producto_id === productoId) ?? null;

  // ---- Vender la pieza: abre el cotizador con la pieza pre-cargada ----
  const venderPieza = (productoId: number) => {
    navigate(`/cotizaciones?pieza=${productoId}`);
  };

  // ---- Foto de la pieza (cámara o galería) ----
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const handleFotoPieza = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (fotoPiezaPreview) URL.revokeObjectURL(fotoPiezaPreview);
    setFotoPieza(file);
    setFotoPiezaPreview(file ? URL.createObjectURL(file) : null);
    e.target.value = '';
  };
  const quitarFotoPieza = () => {
    if (fotoPiezaPreview) URL.revokeObjectURL(fotoPiezaPreview);
    setFotoPieza(null);
    setFotoPiezaPreview(null);
  };

  // ---- Editar pieza de exhibición: abrir + foto + guardar ----
  const abrirEditarPieza = (p: Product) => {
    setEditarPieza(p);
    setEpForm({
      nombre: p.nombre,
      precio_usd: p.precio_venta_base != null ? String(p.precio_venta_base) : '',
      costo_usd: p.precio_costo_base != null ? String(p.precio_costo_base) : '',
    });
    setFotoEp(null);
    if (fotoEpPreview) URL.revokeObjectURL(fotoEpPreview);
    setFotoEpPreview(null);
    setQuitarFotoEp(false);
  };

  const epCameraRef = useRef<HTMLInputElement>(null);
  const epGalleryRef = useRef<HTMLInputElement>(null);
  const handleFotoEp = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (fotoEpPreview) URL.revokeObjectURL(fotoEpPreview);
    setFotoEp(file);
    setFotoEpPreview(file ? URL.createObjectURL(file) : null);
    setQuitarFotoEp(false);
    e.target.value = '';
  };
  const quitarFotoEpArchivo = () => {
    if (fotoEpPreview) URL.revokeObjectURL(fotoEpPreview);
    setFotoEp(null);
    setFotoEpPreview(null);
  };

  const handleEditarPieza = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editarPieza) return;
    const nombre = epForm.nombre.trim();
    if (!nombre) {
      toast.error('Escribe el nombre de la pieza.');
      return;
    }
    const precio = parseFloat(epForm.precio_usd || '0');
    if (!(precio > 0)) {
      toast.error('Indica el precio de venta en dólares.');
      return;
    }
    const costo = parseFloat(epForm.costo_usd || '0');
    setSavingEp(true);
    try {
      await productosService.actualizarProducto(editarPieza.id, {
        nombre: nombre.toUpperCase(),
        precio_venta_base: precio,
        precio_costo_base: costo > 0 ? costo : null,
      });
      if (quitarFotoEp && editarPieza.fotos?.[0]?.id) {
        await eliminarAdjunto(editarPieza.fotos[0].id);
      }
      if (fotoEp) {
        await subirAdjunto(fotoEp, TIPO_ADJUNTO.PRODUCTO, editarPieza.id);
      }
      toast.success('Pieza actualizada.');
      setEditarPieza(null);
      fetchProductos();
    } catch (error: any) {
      console.error('[Editar Pieza] fallo:', error);
      toast.error(extractErrorMessage(error, 'No se pudo actualizar la pieza.'));
    } finally {
      setSavingEp(false);
    }
  };

  // ---- Vistas derivadas ----
  // El buscador actualiza su valor de inmediato; el filtrado y la tabla usan
  // el valor diferido para que cada tecla no bloquee el hilo principal.
  const deferredSearch = useDeferredValue(search);
  const deferredSearchProducto = useDeferredValue(searchProducto);
  const deferredSearchExhibicion = useDeferredValue(searchExhibicion);

  // Un material puede tener stock en VARIAS ubicaciones (depósito, exhibición…):
  // se agrupan todas las filas para mostrar el stock TOTAL y el desglose.
  const stockPorMaterial = useMemo(() => {
    const map = new Map<number, InventarioItem[]>();
    inventario.forEach(item => {
      const arr = map.get(item.material_id) ?? [];
      arr.push(item);
      map.set(item.material_id, arr);
    });
    return map;
  }, [inventario]);

  // Mapa material → categoría (desde el stock o desde el catálogo de materiales)
  const categoriaDeMaterial = useCallback(
    (m: Material) =>
      categoriasMaterial.find(c => c.id === m.categoria_inventario_id)?.nombre ?? null,
    [categoriasMaterial],
  );

  const filteredInv = useMemo(() => {
    const term = deferredSearch.toLowerCase();
    return [...materiales]
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
      .filter((mat) => mat.nombre.toLowerCase().includes(term))
      .filter((mat) => !filtroCatMaterial || mat.categoria_inventario_id === filtroCatMaterial)
      .filter((mat) =>
        !filtroDepto
          ? true
          : filtroDepto === 'GENERAL'
            ? !mat.departamento
            : mat.departamento === filtroDepto,
      );
  }, [materiales, deferredSearch, filtroCatMaterial, filtroDepto]);

  const stockPorProducto = useMemo(() => {
    const map = new Map<number, ProductoInventarioItem[]>();
    invProductos.forEach(item => {
      const arr = map.get(item.producto_id) ?? [];
      arr.push(item);
      map.set(item.producto_id, arr);
    });
    return map;
  }, [invProductos]);

  // Productos comprados para revender. PLÁSTICOS vive en su pestaña propia:
  // se separa por categoría de inventario (misma mecánica de stock/venta).
  // Las líneas (HOGAR / DURARESINA) son categorías PLÁSTICOS*.
  const categoriasPlasticosIds = useMemo(
    () => new Set(categoriasProducto.filter(c => esNombrePlasticos(c.nombre)).map(c => c.id)),
    [categoriasProducto],
  );
  // Categorías hoja: los productos se asignan a la hoja y la raíz solo agrupa.
  const categoriasProductoHoja = useMemo(
    () => categoriasProducto.filter((c) => esCategoriaHoja(c, categoriasProducto)),
    [categoriasProducto],
  );
  const categoriasReventaHoja = useMemo(
    () => categoriasProductoHoja.filter((c) => !esNombrePlasticos(c.nombre)),
    [categoriasProductoHoja],
  );
  const categoriasPlasticosHoja = useMemo(
    () => categoriasProductoHoja.filter((c) => esNombrePlasticos(c.nombre)),
    [categoriasProductoHoja],
  );
  const esProductoPlastico = useCallback(
    (p: Product) =>
      categoriasPlasticosIds.size > 0 && p.categoria_inventario_id != null && categoriasPlasticosIds.has(p.categoria_inventario_id),
    [categoriasPlasticosIds],
  );
  const productosReventa = useMemo(
    () => productos.filter(p => p.es_reventa && !esProductoPlastico(p)),
    [productos, esProductoPlastico],
  );
  const filteredProductos = useMemo(() => {
    const term = deferredSearchProducto.toLowerCase();
    // La búsqueda cubre nombre y código (el código es clave para las promociones).
    const coincideProducto = (p: Product) =>
      p.nombre.toLowerCase().includes(term) || (p.codigo || '').toLowerCase().includes(term);
    return [...productosReventa]
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
      .filter(coincideProducto)
      .filter((p) => !filtroCatProducto || p.categoria_inventario_id === filtroCatProducto);
  }, [productosReventa, deferredSearchProducto, filtroCatProducto]);
  const productosPlasticos = useMemo(
    () => productos.filter(p => p.es_reventa && esProductoPlastico(p)),
    [productos, esProductoPlastico],
  );
  const filteredProductosPlasticos = useMemo(() => {
    const term = deferredSearchProducto.toLowerCase();
    const coincideProducto = (p: Product) =>
      p.nombre.toLowerCase().includes(term) || (p.codigo || '').toLowerCase().includes(term);
    return [...productosPlasticos]
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
      .filter(coincideProducto)
      .filter((p) => !filtroCatProducto || p.categoria_inventario_id === filtroCatProducto);
  }, [productosPlasticos, deferredSearchProducto, filtroCatProducto]);
  const idsProductosPlasticos = useMemo(
    () => new Set(productosPlasticos.map(p => p.id)),
    [productosPlasticos],
  );
  const alertasPlasticos = useMemo(
    () => alertasProductos.filter(a => idsProductosPlasticos.has(a.producto_id)),
    [alertasProductos, idsProductosPlasticos],
  );
  const alertasReventa = useMemo(
    () => alertasProductos.filter(a => !idsProductosPlasticos.has(a.producto_id)),
    [alertasProductos, idsProductosPlasticos],
  );

  // ---- Exhibición: piezas del showroom ----
  // Fuente: productos marcados es_exhibicion (aunque aún no tengan stock) +
  // productos del catálogo con stock en ubicaciones tipo "EXHIBIC...".
  const ubicacionesExhibicion = useMemo(
    () => ubicaciones.filter(u => esNombreExhibicion(u.nombre)),
    [ubicaciones],
  );
  const stockExhPorProducto = useMemo(() => {
    const map = new Map<number, ProductoInventarioItem[]>();
    invProductos.forEach(item => {
      if (esNombreExhibicion(item.ubicacion_nombre)) {
        const arr = map.get(item.producto_id) ?? [];
        arr.push(item);
        map.set(item.producto_id, arr);
      }
    });
    return map;
  }, [invProductos]);
  const filasExhibicion = useMemo(() => {
    const filas: FilaExhibicion[] = [];
    const vistos = new Set<number>();
    for (const p of productosExh) {
      // Las dadas de baja (vendidas/agotadas) desaparecen del listado.
      if (!p.es_exhibicion || p.activo === false) continue;
      const stock = (stockExhPorProducto.get(p.id) ?? []).reduce(
        (a, f) => a + (parseFloat(String(f.cantidad)) || 0),
        0,
      );
      filas.push(buildFilaExhibicion(p, stock));
      vistos.add(p.id);
    }
    for (const [pid, filasStock] of stockExhPorProducto) {
      if (vistos.has(pid)) continue;
      const p = productosExh.find(x => x.id === pid) ?? productosTodos.find(x => x.id === pid);
      if (!p) continue;
      const stock = filasStock.reduce((a, f) => a + (parseFloat(String(f.cantidad)) || 0), 0);
      filas.push(buildFilaExhibicion(p, stock));
    }
    return filas;
  }, [productosExh, productosTodos, stockExhPorProducto]);
  const filasExhibicionFiltradas = useMemo(() => {
    const q = deferredSearchExhibicion.toLowerCase().trim();
    return filasExhibicion
      .filter(f => {
        if (!q) return true;
        return f.nombre.toLowerCase().includes(q) || String(f.producto_id).includes(q);
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }, [filasExhibicion, deferredSearchExhibicion]);
  const piezasEnExhibicion = useMemo(
    () => filasExhibicionFiltradas.reduce((a, f) => a + f.stock, 0),
    [filasExhibicionFiltradas],
  );
  const valorExhibicion = useMemo(
    () => filasExhibicionFiltradas.reduce((a, f) => a + valorFilaExhibicion(f), 0),
    [filasExhibicionFiltradas],
  );

  const materialSeleccionado = materiales.find(m => m.id === selectedMaterialId);
  const productoSeleccionado =
    productosTodos.find(p => p.id === selectedProductoId) ??
    productosExh.find(p => p.id === selectedProductoId) ??
    productos.find(p => p.id === selectedProductoId);

  const inputCls = "w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl p-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono";
  const selectCls = "w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl p-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary";

  const stockPill = useCallback((tieneStock: boolean, cantidad: number, isLowStock: boolean) => (
    <span
      className={`px-2.5 py-0.5 rounded-full text-xs font-bold whitespace-nowrap ${
        !tieneStock || isLowStock
          ? 'bg-red-50 text-red-700 border border-red-200'
          : 'bg-yeikar-tertiary text-yeikar-secondary border border-yeikar-secondary-light/15'
      }`}
    >
      {tieneStock ? fmtES(cantidad) : '0'}
    </span>
  ), []);

  const insumoStock = useCallback((m: Material) => {
    const filas = stockPorMaterial.get(m.id) ?? [];
    const c = filas.reduce((a, f) => a + (parseFloat(String(f.cantidad)) || 0), 0);
    return { filas, s: filas[0], c, low: c <= (m.stock_minimo ?? 8) };
  }, [stockPorMaterial]);

  const crudoColumns = useMemo<DataColumn<Crudo>[]>(() => [
    {
      key: 'nombre',
      header: 'Ítem',
      render: (c) => (
        <div className="flex items-center gap-2.5">
          {c.foto_url ? (
            <img src={c.foto_url} alt={c.nombre} className="w-24 h-24 rounded-xl object-cover border border-yeikar-secondary-light/15 shrink-0" />
          ) : (
            <span className="w-24 h-24 rounded-xl bg-yeikar-tertiary flex items-center justify-center text-yeikar-secondary/40 font-black text-2xl shrink-0">N</span>
          )}
          <span className="font-semibold text-yeikar-secondary">{c.nombre}</span>
        </div>
      ),
      mobilePrimary: true,
    },
    {
      key: 'cantidad',
      header: 'Stock',
      render: (c) => <span className="font-mono text-xs font-bold text-yeikar-secondary">{fmtES(c.cantidad)}</span>,
      mobileLabel: 'Stock',
    },
    {
      key: 'costo',
      header: 'Costo c/u (COP)',
      render: (c) => (
        <span className="font-mono text-xs text-yeikar-neutral/70">
          {c.costo_unitario != null ? `$${fmtES(Number(c.costo_unitario))}` : '—'}
        </span>
      ),
      mobileLabel: 'Costo c/u',
    },
    {
      key: 'acciones',
      header: '',
      render: (c) => (
        <div className="flex items-center gap-3 whitespace-nowrap">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setAsignarCrudoTarget(c);
              setDetallePedidoInput('');
            }}
            className="text-xs font-bold text-yeikar-secondary hover:underline"
          >
            Asignar a pedido
          </button>
        </div>
      ),
    },
  ], []);

  const filteredCrudo = useMemo(
    () => [...crudo].sort((a, b) =>
      a.nombre.toLowerCase().localeCompare(b.nombre.toLowerCase(), 'es'),
    ),
    [crudo],
  );

  const insumoColumns = useMemo<DataColumn<Material>[]>(() => [
    {
      key: 'nombre',
      header: 'Material',
      render: (m) => (
        <div className="min-w-0">
          <span className="font-semibold text-yeikar-secondary block truncate">{m.nombre}</span>
          {m.largo_cm != null && m.ancho_cm != null && (
            <span className="text-[10px] font-mono text-yeikar-neutral/40">{m.largo_cm}×{m.ancho_cm} cm</span>
          )}
        </div>
      ),
      mobilePrimary: true,
    },
    {
      key: 'categoria',
      header: 'Categoría',
      render: (m) => {
        const nombre = categoriaDeMaterial(m);
        return nombre ? (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-yeikar-tertiary text-yeikar-secondary/70 border border-yeikar-secondary-light/10 whitespace-nowrap">{nombre}</span>
        ) : (
          <span className="text-xs italic text-yeikar-neutral/30">—</span>
        );
      },
      mobileLabel: 'Categoría',
    },
    {
      key: 'departamento',
      header: 'Departamento',
      render: (m) => {
        const label = labelDepartamento(m.departamento);
        return label ? (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-yeikar-primary/10 text-yeikar-primary border border-yeikar-primary/20 whitespace-nowrap">{label}</span>
        ) : (
          <span className="text-xs italic text-yeikar-neutral/30">General</span>
        );
      },
      mobileLabel: 'Departamento',
    },
    {
      key: 'ubicacion',
      header: 'Ubicación',
      render: (m) => {
        const { filas } = insumoStock(m);
        if (filas.length === 0) return <span className="text-xs italic text-yeikar-neutral/30">Sin stock</span>;
        if (filas.length === 1) return filas[0].ubicacion_nombre;
        return (
          <div className="space-y-0.5">
            {filas.map((f) => (
              <div key={f.id} className="text-[11px] text-yeikar-neutral/70 whitespace-nowrap">
                {f.ubicacion_nombre}:{' '}
                <span className="font-mono font-semibold text-yeikar-secondary">
                  {fmtES(parseFloat(String(f.cantidad)) || 0)}
                </span>
              </div>
            ))}
          </div>
        );
      },
      mobileLabel: 'Ubicación',
    },
    {
      key: 'stock',
      header: 'Stock Actual',
      render: (m) => {
        const { c, low } = insumoStock(m);
        return stockPill(c > 0, c, low);
      },
      mobileHidden: true,
    },
    {
      key: 'min',
      header: 'Stock Mín.',
      render: (m) => (
        <span className="font-mono text-xs text-yeikar-neutral/60">{fmtES(m.stock_minimo ?? 8)}</span>
      ),
      mobileLabel: 'Mínimo',
    },
    {
      key: 'unidad',
      header: 'Unidad',
      render: (m) => <span className="font-mono text-xs text-yeikar-neutral/60">{m.unidad_medida?.abreviatura || 'Unid'}</span>,
      mobileLabel: 'Unidad',
    },
    {
      key: 'precio',
      header: 'Precio Unitario',
      render: (m) => (
        <span className="font-mono text-xs text-yeikar-neutral/60">
          {m.costo_base > 0 ? fmtES(m.costo_base) : <span className="italic text-yeikar-neutral/30">Sin precio</span>}
        </span>
      ),
      mobileLabel: 'Precio',
    },
  ], [categoriaDeMaterial, insumoStock, stockPill]);

  const productoStock = useCallback((p: Product) => {
    const filas = stockPorProducto.get(p.id) ?? [];
    const c = filas.reduce((a, f) => a + (parseFloat(String(f.cantidad)) || 0), 0);
    return { filas, s: filas[0], c, low: c <= (p.stock_minimo ?? 8) };
  }, [stockPorProducto]);

  /** Prefijo del precio según la moneda declarada del producto ($ para COP). */
  const simboloMonedaProducto = useCallback(
    (p: Product) => p.moneda && p.moneda.codigo !== 'COP' ? `${p.moneda.simbolo} ` : '$',
    [],
  );

  const productoColumns = useMemo<DataColumn<Product>[]>(() => [
    {
      key: 'nombre',
      header: 'Producto',
      render: (p) => <span className="font-semibold text-yeikar-secondary">{p.nombre}</span>,
      mobilePrimary: true,
    },
    {
      key: 'codigo',
      header: 'Código',
      render: (p) => <span className="font-mono text-xs text-yeikar-neutral/60">{p.codigo || '—'}</span>,
      mobileLabel: 'Código',
    },
    {
      key: 'ubicacion',
      header: 'Ubicación',
      render: (p) => {
        const { filas } = productoStock(p);
        if (filas.length === 0) return <span className="text-xs italic text-yeikar-neutral/30">Sin stock</span>;
        if (filas.length === 1) return filas[0].ubicacion_nombre;
        return (
          <div className="space-y-0.5">
            {filas.map((f) => (
              <div key={f.id} className="text-[11px] text-yeikar-neutral/70 whitespace-nowrap">
                {f.ubicacion_nombre}:{' '}
                <span className="font-mono font-semibold text-yeikar-secondary">
                  {fmtES(parseFloat(String(f.cantidad)) || 0)}
                </span>
              </div>
            ))}
          </div>
        );
      },
      mobileLabel: 'Ubicación',
    },
    {
      key: 'stock',
      header: 'Stock Actual',
      render: (p) => {
        const { c, low } = productoStock(p);
        return stockPill(c > 0, c, low);
      },
      mobileHidden: true,
    },
    {
      key: 'min',
      header: 'Stock Mín.',
      render: (p) => (
        <span className="font-mono text-xs text-yeikar-neutral/60">{fmtES(p.stock_minimo ?? 8)}</span>
      ),
      mobileLabel: 'Mínimo',
    },
    {
      key: 'precio',
      header: 'Último Precio',
      render: (p) => {
        const { s } = productoStock(p);
        return s?.costo_promedio ? (
          <span className="font-mono text-xs text-yeikar-neutral/60">{simboloMonedaProducto(p)}{fmtES(Number(s.costo_promedio))}</span>
        ) : (
          <span className="italic text-yeikar-neutral/30">—</span>
        );
      },
      mobileLabel: 'Último precio',
    },
    {
      key: 'precio_venta',
      header: 'Precio Venta',
      render: (p) => (
        p.precio_venta_base != null && Number(p.precio_venta_base) > 0 ? (
          <span className="font-mono text-xs font-bold text-yeikar-secondary">
            {simboloMonedaProducto(p)}{fmtES(Number(p.precio_venta_base))}
          </span>
        ) : (
          <span className="italic text-yeikar-neutral/30">—</span>
        )
      ),
      mobileLabel: 'Precio venta',
    },
  ], [productoStock, simboloMonedaProducto, stockPill]);

  const exhibicionColumns = useMemo<DataColumn<FilaExhibicion>[]>(() => [
    {
      key: 'id',
      header: 'ID',
      render: (f) => (
        <span className="font-mono text-xs text-yeikar-neutral/60">#{f.producto_id}</span>
      ),
      mobileHidden: true,
    },
    {
      key: 'pieza',
      header: 'Pieza',
      render: (f) => (
        <div className="flex items-center gap-2.5 min-w-0">
          {f.fotoUrl ? (
            <img src={f.fotoUrl} alt={f.nombre} className="w-24 h-24 rounded-xl object-cover border border-yeikar-secondary-light/15 shrink-0" />
          ) : (
            <span className="w-24 h-24 rounded-xl bg-yeikar-tertiary flex items-center justify-center text-yeikar-secondary/40 font-black text-2xl shrink-0">P</span>
          )}
          <div className="min-w-0">
            <span className="font-semibold text-yeikar-secondary block truncate">{f.nombre}</span>
            <span className="text-[10px] font-mono text-yeikar-neutral/40">#{f.producto_id}{f.codigo ? ` · ${f.codigo}` : ''}</span>
          </div>
        </div>
      ),
      mobilePrimary: true,
    },
    {
      key: 'precio',
      header: 'Precio (USD)',
      render: (f) =>
        f.precioUsd > 0 ? (
          <span className="font-mono text-xs text-yeikar-neutral/60">US$ {fmtES(f.precioUsd)}</span>
        ) : (
          <span className="text-xs italic text-yeikar-neutral/30">—</span>
        ),
      mobileLabel: 'Precio',
    },
    {
      key: 'cantidad',
      header: 'Cantidad',
      render: (f) =>
        f.stock > 0 ? (
          <span className="font-mono text-xs font-bold text-yeikar-secondary">{fmtES(f.stock)}</span>
        ) : (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200 whitespace-nowrap">Sin stock</span>
        ),
      mobileLabel: 'Cantidad',
    },
    {
      key: 'valor',
      header: 'Valor',
      render: (f) => (
        <span className="font-mono text-xs font-bold text-yeikar-secondary">US$ {fmtES(valorFilaExhibicion(f))}</span>
      ),
      mobileLabel: 'Valor',
    },
  ], []);

  const cardBadgeInsumo = useCallback((m: Material) => {
    const { c, low } = insumoStock(m);
    return stockPill(c > 0, c, low);
  }, [insumoStock, stockPill]);

  const cardBadgeProducto = useCallback((p: Product) => {
    const { c, low } = productoStock(p);
    return stockPill(c > 0, c, low);
  }, [productoStock, stockPill]);

  const cardBadgeExhibicion = useCallback((f: FilaExhibicion) =>
    f.stock > 0 ? (
      <span className="font-mono text-xs font-bold text-yeikar-secondary">×{fmtES(f.stock)}</span>
    ) : (
      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">Sin stock</span>
    ), []);

  const cardBadgeCrudo = useCallback((c: Crudo) => (
    <span className="font-mono text-xs font-bold text-yeikar-secondary">{fmtES(c.cantidad)}</span>
  ), []);

  const handleOpenExhibicion = useCallback(
    (f: FilaExhibicion) => handleOpenProducto({ id: f.producto_id }),
    [handleOpenProducto],
  );

  const emptyInsumos = useMemo(() => (
    <div className="p-8 text-center text-sm italic text-yeikar-neutral/40">
      {deferredSearch ? `Sin resultados para "${deferredSearch}"` : 'No hay materiales registrados. Haz clic en "Nuevo Material" para comenzar.'}
    </div>
  ), [deferredSearch]);

  const emptyExhibicion = useMemo(() => (
    <div className="p-8 text-center text-sm italic text-yeikar-neutral/40">
      {deferredSearchExhibicion
        ? `Sin resultados para "${deferredSearchExhibicion}"`
        : 'No hay piezas en exhibición. Usa "Nueva Pieza" para registrar una (nombre, precio y costo en dólares).'}
    </div>
  ), [deferredSearchExhibicion]);

  const emptyCrudo = useMemo(() => (
    <div className="p-8 text-center text-sm italic text-yeikar-neutral/40">
      No hay ítems en crudo. Crea uno con "Nuevo en Crudo". Luego usa "Nueva Producción" para registrar su fabricación y consumos.
    </div>
  ), []);

  const emptyProductos = useMemo(() => (
    <div className="p-8 text-center text-sm italic text-yeikar-neutral/40">
      {deferredSearchProducto ? `Sin resultados para "${deferredSearchProducto}"` : 'No hay productos de reventa (colchones, neveras, etc.). Marca un producto como "Reventa" en Productos.'}
    </div>
  ), [deferredSearchProducto]);

  const emptyPlasticos = useMemo(() => (
    <div className="p-8 text-center text-sm italic text-yeikar-neutral/40">
      {deferredSearchProducto ? `Sin resultados para "${deferredSearchProducto}"` : 'No hay productos de plástico. Crea uno con "Nuevo Producto de Plástico" (se compran y se revenden).'}
    </div>
  ), [deferredSearchProducto]);

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black font-headline text-yeikar-neutral tracking-tight">
            Inventario
          </h1>
          <p className="text-yeikar-neutral/60 mt-1">
            Controla existencias de insumos, productos de reventa y piezas de exhibición, con alertas de stock crítico.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => navigate('/inventario/oficina')}
            className="bg-white border border-yeikar-secondary-light/20 hover:border-yeikar-primary/40 text-yeikar-secondary px-4 py-2.5 rounded-xl font-bold font-headline text-sm transition-colors flex items-center gap-2"
            title="Papelería, cafetería y aseo de oficina"
          >
            Inventario de Oficina
          </button>
          {(tab === 'insumos' || tab === 'productos' || tab === 'plasticos') && (
            <button
              onClick={() => {
                if (cuentasPago.length === 0) void cargarCuentasPago();
                setShowEntradasRegistradas(true);
              }}
              className="bg-white border border-yeikar-secondary-light/20 hover:border-yeikar-primary/40 text-yeikar-secondary px-4 py-2.5 rounded-xl font-bold font-headline text-sm transition-colors"
              title="Corregir entradas registradas"
            >
              Entradas registradas
            </button>
          )}
          {(tab === 'insumos' || tab === 'productos' || tab === 'plasticos') && (
            <button
              onClick={() => {
                if (cuentasPago.length === 0) void cargarCuentasPago();
                setEntradaCorregir(undefined);
                setShowCompraMultiple(true);
              }}
              className="bg-white border border-yeikar-secondary-light/20 hover:border-yeikar-primary/40 text-yeikar-secondary px-4 py-2.5 rounded-xl font-bold font-headline text-sm transition-colors flex items-center gap-2"
              title="Registrar una factura con varios artículos y formas de pago"
            >
              <ReceiptText size={16} /> Entrada de inventario
            </button>
          )}
          {tab === 'insumos' && (
            <button
              onClick={() => setShowMaterialModal(true)}
              className="bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral px-5 py-2.5 rounded-xl font-bold font-headline shadow-sm hover:shadow transition-all flex items-center gap-2 text-sm"
            >
               Nuevo Material
            </button>
          )}
          {(tab === 'productos' || tab === 'plasticos') && (
            <button
              onClick={() => {
                if (cuentasPago.length === 0) void cargarCuentasPago();
                setShowProductoModal(true);
              }}
              className="bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral px-5 py-2.5 rounded-xl font-bold font-headline shadow-sm hover:shadow transition-all flex items-center gap-2 text-sm"
            >
               {tab === 'plasticos' ? 'Nuevo Producto de Plástico' : 'Nuevo Producto de Reventa'}
            </button>
          )}
          {tab === 'exhibicion' && (
            <button
              onClick={() => setShowPiezaModal(true)}
              className="bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral px-5 py-2.5 rounded-xl font-bold font-headline shadow-sm hover:shadow transition-all flex items-center gap-2 text-sm"
            >
              Nueva Pieza
            </button>
          )}
          {tab === 'crudo' && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowCrudoModal(true)}
                className="bg-yeikar-secondary hover:bg-yeikar-secondary/90 text-white px-5 py-2.5 rounded-xl font-bold font-headline shadow-sm hover:shadow transition-all flex items-center gap-2 text-sm"
              >
                Nuevo en Crudo
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 border-b border-yeikar-secondary-light/10 overflow-x-auto scroll-touch whitespace-nowrap">
        {([
          ['insumos', 'Insumos (Materiales)'],
          ['productos', 'Productos de Reventa'],
          ['plasticos', 'Plásticos'],
          ['exhibicion', 'Productos terminados'],
          ['crudo', 'Productos en Crudo'],
          ['cierre', 'Cierre de inventario'],
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => { setTab(key); setFiltroCatProducto(null); }}
            className={`px-5 py-2.5 rounded-t-xl font-headline font-bold text-sm transition-colors ${
              tab === key
                ? 'bg-yeikar-primary/10 text-yeikar-primary border-b-2 border-yeikar-primary'
                : 'text-yeikar-neutral/50 hover:text-yeikar-neutral'
            }`}
          >
            {label}
            {key === 'insumos' && alertas.length > 0 && (
              <span className="ml-2 bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{alertas.length}</span>
            )}
            {key === 'productos' && alertasReventa.length > 0 && (
              <span className="ml-2 bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{alertasReventa.length}</span>
            )}
            {key === 'plasticos' && alertasPlasticos.length > 0 && (
              <span className="ml-2 bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{alertasPlasticos.length}</span>
            )}
            {key === 'exhibicion' && filasExhibicion.length > 0 && (
              <span className="ml-2 bg-yeikar-secondary/10 text-yeikar-secondary text-[10px] font-bold px-1.5 py-0.5 rounded-full">{filasExhibicion.length}</span>
            )}
          </button>
        ))}
      </div>

      {tab === 'cierre' ? (
        <CierreInventarioTab />
      ) : (
        <>
      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-white border border-yeikar-secondary-light/10 rounded-2xl p-5 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-1 bg-yeikar-secondary-light/20" />
          <p className="text-xs font-mono uppercase tracking-widest text-yeikar-neutral/50 mb-1">
            {tab === 'insumos'
              ? 'Materiales Registrados'
              : tab === 'crudo'
                ? 'Productos en Crudo'
                : tab === 'exhibicion'
                  ? 'Piezas en Exhibición'
                  : tab === 'plasticos'
                    ? 'Productos Plásticos'
                    : 'Productos Registrados'}
          </p>
          <p className="text-3xl font-black font-headline text-yeikar-secondary">
            {tab === 'insumos' ? materiales.length : tab === 'crudo' ? crudo.length : tab === 'exhibicion' ? piezasEnExhibicion.toLocaleString('es-ES') : tab === 'plasticos' ? productosPlasticos.length : productosReventa.length}
          </p>
        </div>

        <div className="bg-white border border-yeikar-secondary-light/10 rounded-2xl p-5 shadow-sm relative overflow-hidden">
          <div className={`absolute top-0 left-0 right-0 h-1 ${tab === 'exhibicion' ? 'bg-yeikar-primary' : 'bg-red-300'}`} />
          {tab === 'exhibicion' ? (
            <>
              <p className="text-xs font-mono uppercase tracking-widest text-yeikar-neutral/50 mb-1">Valor del Inventario en Exhibición</p>
              <p className="text-3xl font-black font-headline text-yeikar-primary">${valorExhibicion.toLocaleString('es-ES')}</p>
            </>
          ) : (
            <>
              <p className="text-xs font-mono uppercase tracking-widest text-yeikar-neutral/50 mb-1">Alertas de Stock Bajo</p>
              <p className="text-3xl font-black font-headline text-red-500">
                {tab === 'insumos' ? alertas.length : tab === 'crudo' ? 0 : tab === 'plasticos' ? alertasPlasticos.length : alertasReventa.length}
              </p>
            </>
          )}
        </div>

        <div className="bg-white border border-yeikar-secondary-light/10 rounded-2xl p-5 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-1 bg-yeikar-secondary-light/20" />
          <p className="text-xs font-mono uppercase tracking-widest text-yeikar-neutral/50 mb-1">Bodegas Activas</p>
          <p className="text-3xl font-black font-headline text-yeikar-secondary">{ubicaciones.length}</p>
        </div>
      </div>

      {/* Main Layout */}
      <div className="flex flex-col lg:flex-row gap-6">

        <div className="flex-1 bg-white border border-yeikar-secondary-light/10 rounded-3xl shadow-sm overflow-hidden">
          <div className="p-5 border-b border-yeikar-secondary-light/5 space-y-3">
            <div className="relative w-full sm:w-72">
              <input
                type="text"
                placeholder={tab === 'insumos' ? 'Buscar material...' : tab === 'exhibicion' ? 'Buscar pieza...' : tab === 'plasticos' ? 'Buscar por nombre o código...' : 'Buscar producto...'}
                value={tab === 'productos' || tab === 'plasticos' ? searchProducto : tab === 'exhibicion' ? searchExhibicion : search}
                onChange={(e) => (tab === 'productos' || tab === 'plasticos') ? setSearchProducto(e.target.value) : tab === 'exhibicion' ? setSearchExhibicion(e.target.value) : setSearch(e.target.value)}
                className="w-full bg-yeikar-tertiary/30 border border-yeikar-secondary-light/10 rounded-xl pl-10 pr-4 py-2 text-sm text-yeikar-neutral placeholder-yeikar-neutral/40 focus:outline-none focus:border-yeikar-primary"
              />
              <svg className="absolute left-3 top-3 w-4 h-4 text-yeikar-neutral/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </div>

            {/* Filtro por departamento del taller (insumos) */}
            {tab === 'insumos' && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => setFiltroDepto(null)}
                  className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                    !filtroDepto
                      ? 'bg-yeikar-primary text-white border-yeikar-primary'
                      : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-primary/30'
                  }`}
                >
                  Todos
                </button>
                {DEPARTAMENTOS.map((d) => (
                  <button
                    key={d.valor}
                    onClick={() => setFiltroDepto(filtroDepto === d.valor ? null : d.valor)}
                    className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                      filtroDepto === d.valor
                        ? 'bg-yeikar-primary text-white border-yeikar-primary'
                        : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-primary/30'
                    }`}
                  >
                    {d.label}
                  </button>
                ))}
                <button
                  onClick={() => setFiltroDepto(filtroDepto === 'GENERAL' ? null : 'GENERAL')}
                  className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                    filtroDepto === 'GENERAL'
                      ? 'bg-yeikar-primary text-white border-yeikar-primary'
                      : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-primary/30'
                  }`}
                >
                  General
                </button>
              </div>
            )}

            {/* Filtro por categoría (desglose del inventario) */}
            {tab === 'insumos' && categoriasMaterial.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => setFiltroCatMaterial(null)}
                  className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                    !filtroCatMaterial
                      ? 'bg-yeikar-secondary text-yeikar-tertiary border-yeikar-secondary'
                      : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-secondary/30'
                  }`}
                >
                  Todos
                </button>
                {categoriasMaterial.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setFiltroCatMaterial(filtroCatMaterial === c.id ? null : c.id)}
                    className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                      filtroCatMaterial === c.id
                        ? 'bg-yeikar-secondary text-yeikar-tertiary border-yeikar-secondary'
                        : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-secondary/30'
                    }`}
                  >
                    {c.nombre}
                  </button>
                ))}
              </div>
            )}
            {tab === 'productos' && categoriasReventaHoja.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => setFiltroCatProducto(null)}
                  className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                    !filtroCatProducto
                      ? 'bg-yeikar-secondary text-yeikar-tertiary border-yeikar-secondary'
                      : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-secondary/30'
                  }`}
                >
                  Todos
                </button>
                {categoriasReventaHoja.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setFiltroCatProducto(filtroCatProducto === c.id ? null : c.id)}
                    className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                      filtroCatProducto === c.id
                        ? 'bg-yeikar-secondary text-yeikar-tertiary border-yeikar-secondary'
                        : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-secondary/30'
                    }`}
                  >
                    {etiquetaCategoria(c, categoriasProducto)}
                  </button>
                ))}
              </div>
            )}
            {tab === 'plasticos' && categoriasPlasticosHoja.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => setFiltroCatProducto(null)}
                  className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                    !filtroCatProducto
                      ? 'bg-yeikar-secondary text-yeikar-tertiary border-yeikar-secondary'
                      : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-secondary/30'
                  }`}
                >
                  Todas las líneas
                </button>
                {categoriasPlasticosHoja.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setFiltroCatProducto(filtroCatProducto === c.id ? null : c.id)}
                    className={`text-[11px] font-bold px-3 py-1 rounded-full border transition-colors ${
                      filtroCatProducto === c.id
                        ? 'bg-yeikar-secondary text-yeikar-tertiary border-yeikar-secondary'
                        : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-secondary/30'
                    }`}
                  >
                    {c.nombre.replace(/^PLÁSTICOS\s*/i, '')}
                  </button>
                ))}
              </div>
            )}
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 space-y-4">
              <div className="w-10 h-10 border-4 border-yeikar-primary border-t-transparent rounded-full animate-spin"></div>
              <p className="text-xs font-mono text-yeikar-neutral/60">Cargando existencias...</p>
            </div>
          ) : tab === 'insumos' ? (
            <ResponsiveDataTable
              columns={insumoColumns}
              rows={filteredInv}
              rowKey={rowKeyMaterial}
              cardBadge={cardBadgeInsumo}
              onRowClick={handleOpenMaterial}
              empty={emptyInsumos}
            />
          ) : tab === 'exhibicion' ? (
            <>
              {ubicacionesExhibicion.length === 0 && (
                <div className="m-5 mb-0 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs px-4 py-3">
                  No existe una ubicación de exhibición. Créala en Catálogos → Ubicaciones con el nombre <b>EXHIBICIÓN</b> (o ejecuta las migraciones de Alembic).
                </div>
              )}
              <ResponsiveDataTable
                columns={exhibicionColumns}
                rows={filasExhibicionFiltradas}
                rowKey={rowKeyExhibicion}
                cardBadge={cardBadgeExhibicion}
                onRowClick={handleOpenExhibicion}
                empty={emptyExhibicion}
              />
            </>
          ) : tab === 'crudo' ? (
            <ResponsiveDataTable
              columns={crudoColumns}
              rows={filteredCrudo}
              rowKey={rowKeyCrudo}
              cardBadge={cardBadgeCrudo}
              onRowClick={handleOpenCrudo}
              empty={emptyCrudo}
            />
          ) : tab === 'plasticos' ? (
            <ResponsiveDataTable
              columns={productoColumns}
              rows={filteredProductosPlasticos}
              rowKey={rowKeyProducto}
              cardBadge={cardBadgeProducto}
              onRowClick={handleOpenProducto}
              empty={emptyPlasticos}
            />
          ) : (
            <ResponsiveDataTable
              columns={productoColumns}
              rows={filteredProductos}
              rowKey={rowKeyProducto}
              cardBadge={cardBadgeProducto}
              onRowClick={handleOpenProducto}
              empty={emptyProductos}
            />
          )}
        </div>

        {/* ================= MODAL DETALLE DE INSUMO (movimiento + editar + historial) ================= */}
        {tab === 'insumos' && selectedMaterialId && materialSeleccionado && (() => {
          const stockInfo = insumoStock(materialSeleccionado);
          const sinStockMaterial = Math.abs(stockInfo.c) <= 1e-9;
          const esEntradaMov = movMaterial.tipo === 'ENTRADA' || movMaterial.tipo === 'DEVOLUCION';
          const deptoLabel = DEPARTAMENTOS.find((d) => d.valor === materialSeleccionado.departamento)?.label || 'General';
          const tabs = [
            { key: 'movimiento' as const, label: 'Movimiento' },
            { key: 'editar' as const, label: 'Editar Insumo' },
            { key: 'historial' as const, label: 'Historial' },
          ];
          return (
            <div
              className="fixed inset-0 z-50 bg-yeikar-secondary/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
              onClick={() => setSelectedMaterialId(null)}
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 14 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                onClick={(e) => e.stopPropagation()}
                className="bg-white rounded-3xl shadow-xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-yeikar-secondary-light/10"
              >
                {/* Encabezado con resumen del insumo */}
                <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 pt-5 pb-4 relative">
                  <button
                    onClick={() => setSelectedMaterialId(null)}
                    className="absolute right-4 top-4 p-1.5 rounded-lg hover:bg-white/15 transition-colors"
                    aria-label="Cerrar"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                  <span className="text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-white/60">Detalle de insumo</span>
                  <h3 className="font-headline font-black text-xl truncate pr-10" title={materialSeleccionado.nombre}>
                    {materialSeleccionado.nombre}
                  </h3>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                      <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Stock actual</p>
                      <p className={`font-mono font-bold text-lg leading-tight ${stockInfo.low ? 'text-amber-300' : 'text-white'}`}>
                        {stockInfo.c.toLocaleString('es-ES')}
                        <span className="text-xs font-normal text-white/70"> {materialSeleccionado.unidad_medida?.abreviatura || ''}</span>
                      </p>
                      {stockInfo.filas.length > 1 && (
                        <p
                          className="text-[9px] font-mono text-white/60 leading-tight truncate"
                          title={stockInfo.filas.map((f) => `${f.ubicacion_nombre}: ${(parseFloat(String(f.cantidad)) || 0).toLocaleString('es-ES')}`).join(' · ')}
                        >
                          {stockInfo.filas.map((f) => `${f.ubicacion_nombre}: ${(parseFloat(String(f.cantidad)) || 0).toLocaleString('es-ES')}`).join(' · ')}
                        </p>
                      )}
                    </div>
                    <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                      <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Costo</p>
                      <p className="font-mono font-bold text-lg leading-tight text-white">
                        ${Number(materialSeleccionado.costo_base || 0).toLocaleString('es-ES')}
                      </p>
                    </div>
                    <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                      <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Depto.</p>
                      <p className="font-headline font-bold text-sm leading-tight text-white truncate pt-1">{deptoLabel}</p>
                    </div>
                  </div>
                </div>

                {/* Tabs */}
                <div className="px-6 pt-4">
                  <div className="flex gap-1 p-1 bg-yeikar-tertiary/40 rounded-2xl">
                    {tabs.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => setDetalleTab(t.key)}
                        className={`flex-1 py-2 rounded-xl text-[11px] font-headline font-black uppercase tracking-wider transition-all ${
                          detalleTab === t.key
                            ? 'bg-white shadow text-yeikar-secondary'
                            : 'text-yeikar-neutral/45 hover:text-yeikar-secondary'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

              {/* Cuerpo */}
              <div className="flex-1 overflow-y-auto p-6">
                  {/* ── TAB: Registrar movimiento ── */}
                  {detalleTab === 'movimiento' && (
                    <form aria-label="Movimiento de insumo" onSubmit={handleRegisterMovement} className="space-y-4">
                      {/* Tipo de movimiento (botones) */}
                      <div>
                        <label className="text-xs font-bold text-yeikar-secondary mb-1.5 block">Tipo de movimiento</label>
                        <div className="grid grid-cols-5 gap-1.5">
                          {TIPOS_MOVIMIENTO.map((t) => {
                            const activo = movMaterial.tipo === t;
                            return (
                              <button
                                key={t}
                                type="button"
                                title={HINTS_TIPO[t] || t}
                                onClick={() => setMovMaterial((p) => ({ ...p, tipo: t }))}
                                className={`py-2 rounded-xl border text-[10px] font-headline font-black uppercase tracking-wide transition-all ${
                                  activo
                                    ? `${TIPO_BTN_ACTIVO[t] || 'bg-yeikar-secondary border-yeikar-secondary'} text-white shadow-sm`
                                    : 'bg-white border-yeikar-secondary-light/15 text-yeikar-neutral/50 hover:border-yeikar-secondary-light/40 hover:text-yeikar-secondary'
                                }`}
                              >
                                {t}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-[11px] text-yeikar-neutral/50 mt-2">{HINTS_TIPO[movMaterial.tipo]}</p>
                      </div>

                      {/* Fecha real del movimiento: por defecto HOY; admite un día anterior */}
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Fecha <span className="text-yeikar-neutral/40 font-normal">(por defecto hoy · cámbiala si el movimiento fue otro día)</span>
                        </label>
                        <input
                          type="date"
                          max={hoyVE()}
                          value={movMaterial.fecha}
                          onChange={(e) => setMovMaterial((p) => ({ ...p, fecha: e.target.value }))}
                          className={inputCls}
                        />
                        {movMaterial.fecha && movMaterial.fecha !== hoyVE() && (
                          <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5">
                            Se registrará con fecha anterior. El historial y el libro de entradas usarán ese día.
                          </p>
                        )}
                      </div>

                      {/* Cantidad */}
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Cantidad <span className="text-yeikar-neutral/40 font-normal">({materialSeleccionado.unidad_medida?.abreviatura || materialSeleccionado.unidad_medida?.nombre || ''})</span>
                        </label>
                        <input aria-label="Cantidad" type="number" step="0.01" min="0.01" required placeholder="0.00" value={movMaterial.cantidad} onChange={(e) => setMovMaterial((p) => ({ ...p, cantidad: e.target.value }))} className={inputCls} />
                      </div>

                      {/* Datos de la compra (entradas y devoluciones) */}
                      {esEntradaMov && (
                        <div className="space-y-3 bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-2xl p-4">
                          <p className="text-[10px] font-mono font-bold uppercase tracking-[0.15em] text-yeikar-neutral/45">Datos de la compra · opcional</p>
                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <label className="text-xs font-bold text-yeikar-secondary">
                                Precio unitario ({codMonedaDe(movMaterial.moneda_precio_id)}) <span className="text-yeikar-neutral/40 font-normal">(actualiza el costo)</span>
                              </label>
                              <div className="flex gap-2">
                                <MontoInput
                                  aria-label="Precio unitario"
                                  min="0"
                                  placeholder="0.00"
                                  value={movMaterial.moneda_precio_id === MONEDA_BASE_ID ? movMaterial.costo_unitario : movMaterial.precio_moneda}
                                  onChange={(v) => {
                                    if (movMaterial.moneda_precio_id === MONEDA_BASE_ID) {
                                      setMovMaterial((p) => ({ ...p, costo_unitario: v, precio_moneda: '' }));
                                    } else {
                                      const num = parseFloat(v) || 0;
                                      const t = Number(movMaterial.tasa_precio) || 0;
                                      setMovMaterial((p) => ({
                                        ...p,
                                        precio_moneda: v,
                                        costo_unitario: num > 0 && t > 0 ? (num * t).toFixed(2) : '',
                                      }));
                                    }
                                  }}
                                  className={inputCls}
                                />
                                <select
                                  value={movMaterial.moneda_precio_id}
                                  onChange={(e) => {
                                    const mid = Number(e.target.value) || MONEDA_BASE_ID;
                                    setMovMaterial((p) => ({ ...p, moneda_precio_id: mid, precio_moneda: '', costo_unitario: '', tasa_precio: '' }));
                                  }}
                                  className="w-20 rounded-lg border border-yeikar-secondary-light/20 bg-white px-2 text-xs font-mono"
                                  title="Moneda en la que se digita el precio"
                                >
                                  {monedas.filter((m) => m.activo !== false).map((m) => (
                                    <option key={m.id} value={m.id}>{m.codigo}</option>
                                  ))}
                                </select>
                              </div>
                              {movMaterial.moneda_precio_id !== MONEDA_BASE_ID && (
                                <div className="flex items-center gap-2 pt-1">
                                  <input
                                    type="number"
                                    aria-label="Tasa del precio"
                                    step="any"
                                    min="0"
                                    placeholder={`1 ${codMonedaDe(movMaterial.moneda_precio_id)} = ? COP`}
                                    value={movMaterial.tasa_precio}
                                    required={Number(movMaterial.precio_moneda) > 0}
                                    onChange={(e) => {
                                      const t = e.target.value;
                                      const tnum = parseFloat(t) || 0;
                                      const enMoneda = parseFloat(movMaterial.precio_moneda || '0') || 0;
                                      setMovMaterial((p) => ({
                                        ...p,
                                        tasa_precio: t,
                                        costo_unitario: enMoneda > 0 && tnum > 0 ? (enMoneda * tnum).toFixed(2) : '',
                                      }));
                                    }}
                                    className={inputCls}
                                  />
                                  <span className="text-[10px] font-mono text-yeikar-neutral/60 whitespace-nowrap">
                                    = ${(Number(movMaterial.costo_unitario || 0)).toLocaleString('es-CO', { maximumFractionDigits: 2 })} COP
                                  </span>
                                </div>
                              )}
                            </div>
                            <div className="space-y-1">
                              <label className="text-xs font-bold text-yeikar-secondary">
                                La Llevada <span className="text-yeikar-neutral/40 font-normal">(flete por unidad — genera gasto)</span>
                              </label>
                              <MontoInput aria-label="Flete por unidad" min="0" placeholder="0.00" value={movMaterial.llevada} onChange={(v) => setMovMaterial((p) => ({ ...p, llevada: v }))} className={inputCls} />
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <label className="text-xs font-bold text-yeikar-secondary">
                                Proveedor <span className="text-yeikar-neutral/40 font-normal">(dónde compró)</span>
                              </label>
                              <input
                                type="text"
                                value={movMaterial.proveedor_nombre}
                                onChange={(e) => setMovMaterial((p) => ({ ...p, proveedor_nombre: e.target.value }))}
                                placeholder="Ej. Distribuidora Maderas C.A."
                                className={inputCls.replace('font-mono', '')}
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-xs font-bold text-yeikar-secondary">
                                Cliente <span className="text-yeikar-neutral/40 font-normal">(comprado para)</span>
                              </label>
                              <input
                                type="text"
                                value={movMaterial.cliente_nombre}
                                onChange={(e) => setMovMaterial((p) => ({ ...p, cliente_nombre: e.target.value }))}
                                placeholder="Ej. Cliente sin registrar"
                                className={inputCls.replace('font-mono', '')}
                              />
                            </div>
                          </div>

                          {movMaterial.tipo === 'ENTRADA' && (
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label className="text-xs font-bold text-yeikar-secondary">
                                  Zona / Departamento <span className="text-yeikar-neutral/40 font-normal">(a dónde va)</span>
                                </label>
                                <SearchSelect
                                  value={movMaterial.departamento}
                                  onChange={(v) => setMovMaterial((p) => ({ ...p, departamento: v === '' ? '' : String(v) }))}
                                  options={[
                                    { value: '', label: 'General (sin zona)' },
                                    ...DEPARTAMENTOS.map((d) => ({ value: d.valor, label: d.label })),
                                  ]}
                                  placeholder="General..."
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-xs font-bold text-yeikar-secondary">
                                  Quién trajo la compra <span className="text-yeikar-neutral/40 font-normal">(opcional)</span>
                                </label>
                                <input
                                  type="text"
                                  value={movMaterial.recibido_por}
                                  onChange={(e) => setMovMaterial((p) => ({ ...p, recibido_por: e.target.value }))}
                                  placeholder="Ej. Juan / mensajería"
                                  className={inputCls.replace('font-mono', '')}
                                />
                              </div>
                            </div>
                          )}

                          {movMaterial.tipo === 'ENTRADA' && parseFloat(movMaterial.costo_unitario || '0') > 0 && (
                            <div className="space-y-2 pt-1 border-t border-yeikar-secondary-light/10">
                              <div className="flex items-center justify-between">
                                <label className="text-xs font-bold text-yeikar-secondary">
                                  % Descuento por pago de contado / al mayor
                                </label>
                                <span className="text-[10px] text-yeikar-neutral/40">Opcional</span>
                              </div>
                              <div className="relative">
                                <input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="0.1"
                                  placeholder="Ej: 10"
                                  value={movMaterial.descuento_porcentaje}
                                  onChange={(e) => setMovMaterial((p) => ({ ...p, descuento_porcentaje: e.target.value }))}
                                  className={`${inputCls} pr-8`}
                                />
                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-yeikar-neutral/40">%</span>
                              </div>

                              {parseFloat(movMaterial.descuento_porcentaje || '0') > 0 && (() => {
                                const bruto = parseFloat(movMaterial.costo_unitario || '0') || 0;
                                const desc = parseFloat(movMaterial.descuento_porcentaje || '0') || 0;
                                const montoDesc = (bruto * desc) / 100;
                                const neto = Math.max(0, bruto - montoDesc);
                                return (
                                  <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2 text-[11px] space-y-1 text-emerald-900">
                                    <div className="flex justify-between">
                                      <span>Precio lista:</span>
                                      <span className="font-mono">${bruto.toLocaleString('es-CO', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                    <div className="flex justify-between text-emerald-700 font-semibold">
                                      <span>Descuento ({desc}%):</span>
                                      <span className="font-mono">-${montoDesc.toLocaleString('es-CO', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                    <div className="flex justify-between font-bold border-t border-emerald-200 pt-1 text-emerald-950">
                                      <span>Costo neto a registrar:</span>
                                      <span className="font-mono">${neto.toLocaleString('es-CO', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                  </div>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Resumen visible de la compra: flete por unidad, costo real y TOTAL */}
                      {movMaterial.tipo === 'ENTRADA' && (() => {
                        const bruto = parseFloat(movMaterial.costo_unitario || '0') || 0;
                        const cant = parseFloat(movMaterial.cantidad || '0') || 0;
                        if (bruto <= 0 || cant <= 0) return null;
                        const descPct = parseFloat(movMaterial.descuento_porcentaje || '0') || 0;
                        const netoUnit = Math.round(Math.max(0, bruto * (1 - descPct / 100)) * 100) / 100;
                        // "La llevada" es el flete POR UNIDAD: el total se multiplica por la cantidad.
                        const fleteUnidad = parseFloat(movMaterial.llevada || '0') || 0;
                        const llevadaTotal = fleteUnidad * cant;
                        const costoRealUnidad = netoUnit + fleteUnidad;
                        const subtotal = netoUnit * cant;
                        const total = subtotal + llevadaTotal;
                        const fmt = (n: number, d = 2) => `$${n.toLocaleString('es-CO', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
                        const unidad = materialSeleccionado.unidad_medida?.abreviatura || materialSeleccionado.unidad_medida?.nombre || 'u';
                        return (
                          <div className="bg-white/70 border border-yeikar-secondary-light/15 rounded-2xl p-4 space-y-2 shadow-sm">
                            <p className="text-[10px] font-mono font-bold uppercase tracking-[0.15em] text-yeikar-neutral/45">Resumen de la compra</p>
                            <div className="space-y-1.5 text-[12px]">
                              <div className="flex justify-between text-yeikar-neutral/70">
                                <span>Precio unitario neto</span>
                                <span className="font-mono">{fmt(netoUnit)} <span className="text-yeikar-neutral/40">/ {unidad}</span></span>
                              </div>
                              {fleteUnidad > 0 && (
                                <div className="flex justify-between text-yeikar-neutral/70">
                                  <span>Flete por unidad</span>
                                  <span className="font-mono">{fmt(fleteUnidad)} / {unidad}</span>
                                </div>
                              )}
                              <div className="flex justify-between font-semibold text-yeikar-secondary">
                                <span>Costo unitario real</span>
                                <span className="font-mono">{fmt(costoRealUnidad)}</span>
                              </div>
                              <div className="border-t border-yeikar-secondary-light/10 pt-1.5 space-y-1">
                                <div className="flex justify-between text-yeikar-neutral/70">
                                  <span>{cant.toLocaleString('es-CO')} × {fmt(netoUnit)}</span>
                                  <span className="font-mono">{fmt(subtotal)}</span>
                                </div>
                                {fleteUnidad > 0 && (
                                  <div className="flex justify-between text-amber-700">
                                    <span>+ La llevada (flete) <span className="text-amber-700/60">{cant.toLocaleString('es-CO')} × {fmt(fleteUnidad)}</span></span>
                                    <span className="font-mono">{fmt(llevadaTotal)}</span>
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center justify-between bg-yeikar-secondary text-white rounded-xl px-3.5 py-2.5 mt-1 shadow-sm">
                                <span className="text-[10px] font-headline font-black uppercase tracking-[0.18em] text-yeikar-primary">Total compra</span>
                                <span className="font-mono font-black text-lg">{fmt(total)}</span>
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Pago: SIEMPRE visible al elegir ENTRADA, antes de
                          digitar cantidad o costo (Paola registra entradas
                          sin precio y también debe ver la pregunta). */}
                      {movMaterial.tipo === 'ENTRADA' && (() => {
                        const { cuentaId, monedaId } = parsePagoKey(movMaterial.pago_key);
                        const brutoRef = parseFloat(movMaterial.costo_unitario || '0') || 0;
                        const descPct = parseFloat(movMaterial.descuento_porcentaje || '0') || 0;
                        const netoUnit = Math.round(Math.max(0, brutoRef * (1 - descPct / 100)) * 100) / 100;
                        const cantRef = parseFloat(movMaterial.cantidad || '0') || 0;
                        const totalRef = netoUnit * cantRef;
                        // "La llevada" es flete POR UNIDAD → el gasto/deuda usa el total
                        const llevadaRef = (parseFloat(movMaterial.llevada || '0') || 0) * cantRef;
                        const granTotalRef = totalRef + llevadaRef;
                        const pagoCod = codMonedaDe(monedaId);
                        const necesitaTasa = !!cuentaId && monedaId !== MONEDA_BASE_ID;
                        const par = resolverParMonedas('COP', pagoCod);
                        const tasaNum = parseFloat(movMaterial.tasa_pago || '0') || 0;
                        const tasaValida = necesitaTasa && tasaNum > 0;
                        const deduc = !cuentaId ? 0 : pagosExtraMaterial.length > 0
                          ? Number(montoPrincipalMaterial) || 0
                          : convertirMonedaHumana(granTotalRef, 'COP', pagoCod, tasaNum);
                        return (
                          <div className="space-y-3">
                            <div className="space-y-1">
                              <label className="text-xs font-bold text-yeikar-secondary">
                                ¿Se pagó esta entrada? <span className="text-yeikar-neutral/40 font-normal">(elige la cuenta; si no, queda fiada)</span>
                              </label>
                              <SearchSelect
                                value={movMaterial.pago_key}
                                onChange={(v) => {
                                  const key = String(v);
                                  setMovMaterial((p) => ({
                                    ...p, pago_key: key,
                                    tasa_pago: parsePagoKey(key).monedaId === parsePagoKey(p.pago_key).monedaId ? p.tasa_pago : '',
                                  }));
                                  setMontoPrincipalMaterial('');
                                  if (!parsePagoKey(key).cuentaId) setPagosExtraMaterial([]);
                                }}
                                options={[
                                  { value: '', label: 'No se pagó — quedó fiada al proveedor' },
                                  ...cuentasPago.map((c) => ({ value: c.key, label: `Sí, desde ${c.nombre} · ${c.codigo}` })),
                                ]}
                                placeholder="Elige la cuenta si se pagó..."
                              />
                            </div>
                            {!cuentaId && granTotalRef > 0 && (
                              <div className="space-y-1.5">
                                <p className="text-[11px] text-red-600/80 bg-red-50/70 border border-red-100 rounded-lg px-3 py-2">
                                  Se registrará una deuda de ≈ <b>${granTotalRef.toLocaleString('es-CO')} COP</b>
                                  {' '}(compra + llevada) en <b>Egresos y Gastos → Por Pagar</b>.
                                </p>
                                {!movMaterial.proveedor_nombre && (
                                  <p className="text-[11px] font-bold text-red-600">
                                    Al fiar es obligatorio indicar el proveedor (campo de arriba).
                                  </p>
                                )}
                              </div>
                            )}
                            {!cuentaId && cantRef <= 0 && (
                              <p className="text-[11px] text-yeikar-neutral/60 bg-white/70 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                                Escribe la cantidad de la entrada. Si no se pagó, la deuda se calcula con el costo unitario × cantidad.
                              </p>
                            )}
                            {!cuentaId && cantRef > 0 && granTotalRef <= 0 && (
                              <p className="text-[11px] text-yeikar-neutral/60 bg-white/70 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                                Sin costo unitario no hay deuda que registrar: la entrada solo suma stock.
                              </p>
                            )}
                            {necesitaTasa && (
                              <div className="space-y-1">
                                <label className="text-xs font-bold text-yeikar-secondary">
                                  Tasa de cambio * <span className="text-yeikar-neutral/40 font-normal">({par.label})</span>
                                </label>
                                <input aria-label="Tasa del pago principal" type="number" step="any" min="0" required value={movMaterial.tasa_pago} onChange={(e) =>
                                  setMovMaterial((p) => ({ ...p, tasa_pago: e.target.value }))
                                } placeholder={`Ej: ${par.placeholder}`} className={inputCls} />
                              </div>
                            )}
                            {!!cuentaId && parseFloat(movMaterial.cantidad || '0') > 0 && (
                              tasaValida ? (
                                <div className="text-[11px] text-emerald-900 bg-emerald-50/70 border border-emerald-100 rounded-lg px-3 py-2 space-y-0.5">
                                  <p>
                                    Se descontarán ≈ <b>${deduc.toLocaleString('es-CO', { maximumFractionDigits: 2 })} {pagoCod}</b> desde <b>{cuentasPago.find((c) => c.key === movMaterial.pago_key)?.nombre}</b>
                                  </p>
                                  <p className="text-[10px] text-emerald-700/80">
                                    Compra: <span className="font-mono">${totalRef.toLocaleString('es-CO')} COP</span>
                                    {llevadaRef > 0 && <> · Llevada: <span className="font-mono">${llevadaRef.toLocaleString('es-CO')} COP</span></>}
                                    {' '}· tasa {tasaNum.toLocaleString('es-CO')}
                                  </p>
                                </div>
                              ) : necesitaTasa ? (
                                <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-3 py-2">
                                  La compra {llevadaRef > 0 ? '+ llevada ' : ''}suma ≈ <b>${granTotalRef.toLocaleString('es-CO')} COP</b> · escribe la tasa <b>({par.label})</b> para calcular cuánto se descuenta en {pagoCod}.
                                </p>
                              ) : (
                                <p className="text-[11px] text-emerald-900 bg-emerald-50/70 border border-emerald-100 rounded-lg px-3 py-2">
                                  Se descontarán ≈ <b>${deduc.toLocaleString('es-CO', { maximumFractionDigits: 2 })} {pagoCod}</b> desde <b>{cuentasPago.find((c) => c.key === movMaterial.pago_key)?.nombre}</b>
                                </p>
                              )
                            )}
                          </div>
                        );
                      })()}

                      {/* Pagos mixtos (insumos): primero CUÁNTO sale de la
                          cuenta principal y luego cuánto de la(s) extra(s). */}
                      {movMaterial.tipo === 'ENTRADA' && (() => {
                        const pagoPrincipal = parsePagoKey(movMaterial.pago_key)
                        if (!pagoPrincipal.cuentaId) return null;
                        const bruto = parseFloat(movMaterial.costo_unitario || '0') || 0;
                        const desc = parseFloat(movMaterial.descuento_porcentaje || '0') || 0;
                        const netoUnit = Math.round(Math.max(0, bruto * (1 - desc / 100)) * 100) / 100;
                        const cant = parseFloat(movMaterial.cantidad || '0') || 0;
                        const totalNeto = Math.round(cant * netoUnit * 100) / 100;
                        const fleteTotal = Math.round((Number(movMaterial.llevada) || 0) * cant * 100) / 100;
                        const totalConFlete = Math.round((totalNeto + fleteTotal) * 100) / 100;
                        const pagoCod = codMonedaDe(pagoPrincipal.monedaId);
                        const tasaNum = parseFloat(movMaterial.tasa_pago || '0') || 0;
                        const principalNum = parseFloat(montoPrincipalMaterial || '0') || 0;
                        const equivPrincipal = pagoCod === 'COP'
                          ? principalNum
                          : (tasaNum > 0 ? convertirMonedaHumana(principalNum, pagoCod, 'COP', tasaNum) : 0);
                        const cuentaPrincipal = cuentasPago.find((c) => c.key === movMaterial.pago_key);
                        return (
                          <div className="space-y-2">
                            {pagosExtraMaterial.length === 0 ? (
                              <button
                                type="button"
                                onClick={() => {
                                  const inicial = convertirMonedaHumana(totalConFlete, 'COP', pagoCod, tasaNum);
                                  setMontoPrincipalMaterial(String(Math.round(inicial * 100) / 100));
                                  setPagosExtraMaterial([{ key: '', monto: '', tasa: '', fecha: '' }]);
                                }}
                                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50/80 px-3 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-100 transition-colors"
                              >
                                + Se pagó parte con otra cuenta / método
                              </button>
                            ) : (
                              <>
                                <div className="rounded-xl border border-yeikar-secondary-light/15 bg-white/70 p-3 space-y-1">
                                  <label className="text-[10px] font-bold text-yeikar-neutral/60 uppercase tracking-wider">
                                    ¿Cuánto sale de {cuentaPrincipal?.nombre ?? 'la cuenta principal'}? ({pagoCod})
                                  </label>
                                  <input
                                    type="number" step="0.01" min="0"
                                    aria-label={`Monto de la cuenta principal (${pagoCod})`}
                                    value={montoPrincipalMaterial}
                                    onChange={(e) => setMontoPrincipalMaterial(e.target.value)}
                                    placeholder="0.00"
                                    className={inputCls}
                                  />
                                  {pagoCod !== 'COP' && (
                                    <p className="text-[10px] font-mono text-yeikar-neutral/50">
                                      ≈ {equivPrincipal.toLocaleString('es-CO', { maximumFractionDigits: 2 })} COP
                                      {tasaNum > 0 ? ` · tasa ${tasaNum.toLocaleString('es-CO')}` : ' · falta la tasa'}
                                    </p>
                                  )}
                                </div>
                                <PagosMixtosEditor
                                  filas={pagosExtraMaterial}
                                  cuentas={cuentasPago.map((c) => ({ key: c.key, label: c.nombre, monedaId: c.monedaId ?? 1, codigo: c.codigo }))}
                                  codigoDestino="COP"
                                  totalDestino={totalConFlete}
                                  tolerancia={toleranciaPagos([
                                    { key: movMaterial.pago_key, tasa: movMaterial.tasa_pago }, ...pagosExtraMaterial,
                                  ], cuentasPago.map((c) => ({ key: c.key, label: c.nombre, monedaId: c.monedaId ?? 1, codigo: c.codigo })), 'COP')}
                                  exigirCuadre
                                  equivalentePrincipal={equivPrincipal}
                                  onChange={setPagosExtraMaterial}
                                />
                              </>
                            )}
                          </div>
                        );
                      })()}

                      {/* Observaciones */}
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Observaciones</label>
                        <textarea rows={2} placeholder="Detalle o referencia..." value={movMaterial.observaciones} onChange={(e) => setMovMaterial((p) => ({ ...p, observaciones: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl p-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary" />
                      </div>

                      <button
                        type="submit"
                        disabled={savingMov}
                        className="w-full py-3 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50 shadow-gold"
                      >
                        {savingMov ? 'Registrando...' : 'Registrar Movimiento'}
                      </button>
                    </form>
                  )}

                  {/* ── TAB: Editar insumo ── */}
                  {detalleTab === 'editar' && (
                    <form onSubmit={handleSaveMaterial} className="space-y-3">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Nombre</label>
                        <input type="text" required value={editMaterial.nombre} onChange={(e) => setEditMaterial((p) => ({ ...p, nombre: e.target.value }))} className={inputCls.replace('font-mono', '').replace(' uppercase', '')} />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-xs font-bold text-yeikar-secondary">Precio Unitario</label>
                          <MontoInput min="0" value={editMaterial.costo_base} onChange={(v) => setEditMaterial((p) => ({ ...p, costo_base: v }))} className={inputCls} />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-bold text-yeikar-secondary">Stock Mínimo</label>
                          <input type="number" min="0" step="0.5" value={editMaterial.stock_minimo} onChange={(e) => setEditMaterial((p) => ({ ...p, stock_minimo: e.target.value }))} className={inputCls} />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Categoría de Inventario</label>
                        <SearchSelect
                          value={editMaterial.categoria_inventario_id}
                          onChange={(v) => setEditMaterial((p) => ({ ...p, categoria_inventario_id: String(v) }))}
                          options={[{ value: '', label: 'Sin categoría' }, ...categoriasMaterial.map((c) => ({ value: c.id, label: c.nombre }))]}
                          placeholder="Sin categoría..."
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Departamento</label>
                        <SearchSelect
                          value={editMaterial.departamento ?? ''}
                          onChange={(v) => setEditMaterial((p) => ({ ...p, departamento: v ? String(v) : null }))}
                          options={[
                            { value: '', label: 'General (sin departamento)' },
                            ...DEPARTAMENTOS.map((d) => ({ value: d.valor, label: d.label })),
                          ]}
                          placeholder="General..."
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Unidad base <span className="text-yeikar-neutral/40 font-normal">(la de compra)</span>
                        </label>
                        <SearchSelect
                          value={editMaterial.unidad_medida_id}
                          onChange={(v) => setEditMaterial((p) => ({ ...p, unidad_medida_id: String(v) }))}
                          options={unidades.map((u) => ({ value: u.id, label: `${u.nombre} (${u.abreviatura})` }))}
                          placeholder="Seleccione..."
                        />
                      </div>

                      {/* Unidades de uso: equivalencias PRÁCTICAS del taller para
                          insumos líquidos/densos (colbón, laca, tiner…). El stock
                          y los costos siguen en la unidad base. */}
                      <div className="space-y-2 bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-2xl p-3">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-bold text-yeikar-secondary">
                            Unidades de uso <span className="text-yeikar-neutral/40 font-normal">(líquidos/densos)</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => setUnidadesUsoEdit((p) => [...p, { nombre: '', valor: '', invertida: false }])}
                            className="text-[10px] font-bold text-yeikar-primary hover:text-yeikar-primary-dark transition-colors"
                          >
                            + Agregar
                          </button>
                        </div>
                        {unidadesUsoEdit.length === 0 ? (
                          <p className="text-[10px] text-yeikar-neutral/40">
                            Sin equivalencias: el taller digita en la unidad base. Agrega GALÓN, PISTOLADA,
                            LITRO… cuando el insumo se consuma así.
                          </p>
                        ) : (
                          <div className="space-y-2.5">
                            {unidadesUsoEdit.map((fila, i) => {
                              const abrevBase =
                                unidades.find((u) => String(u.id) === editMaterial.unidad_medida_id)?.abreviatura || 'BASE';
                              const n = parseFloat((fila.valor || '').replace(',', '.'));
                              const nombreU = fila.nombre.trim().toUpperCase() || 'UNIDAD';
                              const factor = n > 0 ? (fila.invertida ? n : 1 / n) : null;
                              const inputMini = 'bg-white border border-yeikar-secondary-light/10 rounded-lg px-2 py-1.5 text-xs font-mono text-yeikar-neutral focus:outline-none focus:border-yeikar-primary';
                              return (
                                <div key={i} className="space-y-1">
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      placeholder="GALÓN"
                                      value={fila.nombre}
                                      onChange={(e) => setUnidadesUsoEdit((p) => p.map((x, j) => (j === i ? { ...x, nombre: e.target.value } : x)))}
                                      className={`flex-1 min-w-0 ${inputMini}`}
                                    />
                                    <button
                                      type="button"
                                      title={fila.invertida
                                        ? `Cambiar a: 1 ${abrevBase} = N ${nombreU}`
                                        : `Cambiar a: 1 ${nombreU} = N ${abrevBase}`}
                                      onClick={() => setUnidadesUsoEdit((p) => p.map((x, j) => (j === i ? { ...x, invertida: !x.invertida } : x)))}
                                      className="shrink-0 text-[10px] font-bold px-1.5 py-1 rounded-lg border border-yeikar-secondary-light/15 text-yeikar-neutral/60 hover:border-yeikar-primary/40 transition-colors"
                                    >
                                      ⇄
                                    </button>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      placeholder="Ej. 5"
                                      value={fila.valor}
                                      onChange={(e) => setUnidadesUsoEdit((p) => p.map((x, j) => (j === i ? { ...x, valor: e.target.value } : x)))}
                                      className={`w-20 shrink-0 ${inputMini}`}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setUnidadesUsoEdit((p) => p.filter((_, j) => j !== i))}
                                      className="shrink-0 text-red-400 hover:text-red-600 text-xs font-bold px-1 transition-colors"
                                      aria-label="Quitar unidad"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                  <p className="text-[10px] font-mono text-yeikar-neutral/50">
                                    {fila.invertida
                                      ? `1 ${nombreU} = ${n > 0 ? n.toLocaleString('es-CO', { maximumFractionDigits: 6 }) : '¿?'} ${abrevBase}`
                                      : `1 ${abrevBase} = ${n > 0 ? n.toLocaleString('es-CO', { maximumFractionDigits: 6 }) : '¿?'} ${nombreU}`}
                                    {factor != null && (
                                      <span className="text-emerald-700">
                                        {' '}→ el taller verá: 1 {nombreU} = {factor.toLocaleString('es-CO', { maximumFractionDigits: 6 })} {abrevBase}
                                      </span>
                                    )}
                                  </p>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="rounded-xl border border-yeikar-secondary-light/10 bg-yeikar-tertiary/10 p-3 space-y-2">
                        <label className="flex items-start gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={editMaterialEsLamina}
                            onChange={(e) => {
                              const activa = e.target.checked;
                              setEditMaterialEsLamina(activa);
                              if (!activa) {
                                setEditMaterial((p) => ({ ...p, largo_cm: '', ancho_cm: '' }));
                              }
                            }}
                            className="mt-0.5 h-4 w-4 accent-yeikar-primary"
                          />
                          <span>
                            <span className="block text-xs font-bold text-yeikar-secondary">Es una lámina (MDF, melamina, espuma…)</span>
                            <span className="block text-[11px] text-yeikar-neutral/50">
                              Actívalo solo si se consume por cortes con costo proporcional al área.
                            </span>
                          </span>
                        </label>
                        {editMaterialEsLamina && (
                          <>
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label className="text-xs font-bold text-yeikar-secondary">Largo Lámina (cm)</label>
                                <input type="number" min="0" step="0.01" placeholder="—" value={editMaterial.largo_cm} onChange={(e) => setEditMaterial((p) => ({ ...p, largo_cm: e.target.value }))} className={inputCls} />
                              </div>
                              <div className="space-y-1">
                                <label className="text-xs font-bold text-yeikar-secondary">Ancho Lámina (cm)</label>
                                <input type="number" min="0" step="0.01" placeholder="—" value={editMaterial.ancho_cm} onChange={(e) => setEditMaterial((p) => ({ ...p, ancho_cm: e.target.value }))} className={inputCls} />
                              </div>
                            </div>
                            {editMaterial.largo_cm && editMaterial.ancho_cm && (
                              <p className="text-[11px] text-emerald-800 bg-emerald-50/70 border border-emerald-100 rounded-lg px-3 py-2">
                                Material laminar: admite consumos por cortes ({(parseFloat(editMaterial.largo_cm) * parseFloat(editMaterial.ancho_cm) / 10000).toFixed(2)} m² por lámina).
                              </p>
                            )}
                          </>
                        )}
                      </div>
                      <button
                        type="submit"
                        disabled={savingEdit}
                        className="w-full py-2.5 bg-yeikar-secondary hover:bg-yeikar-secondary-light text-white rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50"
                      >
                        {savingEdit ? 'Guardando...' : 'Guardar Cambios'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteMaterial}
                        disabled={deletingMaterial || !sinStockMaterial}
                        title={!sinStockMaterial
                          ? `Solo se puede eliminar con stock 0 (actual: ${stockInfo.c.toLocaleString('es-ES')})`
                          : 'Eliminar este insumo del catálogo'}
                        className="w-full py-2.5 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {deletingMaterial
                          ? 'Eliminando...'
                          : !sinStockMaterial
                            ? `No se puede eliminar (stock ${stockInfo.c.toLocaleString('es-ES')})`
                            : 'Eliminar insumo (stock 0)'}
                      </button>
                    </form>
                  )}

                  {/* ── TAB: Historial (kardex) ── */}
                  {detalleTab === 'historial' && (
                    <div>
                      {loadingKardex ? (
                        <div className="flex flex-col items-center justify-center py-8 space-y-3">
                          <div className="w-8 h-8 border-4 border-yeikar-primary border-t-transparent rounded-full animate-spin"></div>
                          <p className="text-xs text-yeikar-neutral/50 font-mono">Cargando historial...</p>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {kardex.length === 0 ? (
                            <p className="text-xs text-yeikar-neutral/40 italic text-center py-4">No se registran movimientos para este material.</p>
                          ) : (
                            kardex.map((mov) => {
                              const isEntry = mov.tipo === 'ENTRADA' || mov.tipo === 'DEVOLUCION';
                              const isAdjustment = mov.tipo === 'AJUSTE';
                              return (
                                <div key={mov.id} className="bg-yeikar-tertiary/10 border border-yeikar-secondary-light/5 rounded-xl p-3 text-xs space-y-1">
                                  <div className="flex items-center justify-between">
                                    <span className={`font-bold uppercase tracking-wider text-[10px] px-2 py-0.5 rounded border ${
                                      isAdjustment ? 'bg-slate-50 text-slate-700 border-slate-200' : isEntry ? 'bg-green-50 text-green-700 border-green-200' : 'bg-red-50 text-red-700 border-red-200'
                                    }`}>
                                      {mov.tipo}
                                    </span>
                                    <span className="font-mono text-[10px] text-yeikar-neutral/40">
                                      {mov.fecha ? new Date(mov.fecha).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}
                                    </span>
                                  </div>
                                  <div className="flex items-baseline justify-between mt-1.5">
                                    <span className="text-yeikar-neutral/60 font-medium">Cantidad:</span>
                                    <span className={`font-mono font-bold text-sm ${isEntry ? 'text-green-600' : 'text-yeikar-secondary'}`}>
                                      {isEntry ? '+' : isAdjustment ? '' : '-'}{parseFloat(mov.cantidad.toString()).toLocaleString('es-ES')}
                                    </span>
                                  </div>
                                  {mov.costo_unitario != null && isEntry && (
                                    <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                      Precio: <span className="font-mono font-semibold">${Number(mov.costo_unitario).toLocaleString('es-ES')}</span>
                                    </p>
                                  )}
                                  {mov.llevada != null && Number(mov.llevada) > 0 && (
                                    <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                      Llevada (flete): <span className="font-mono font-semibold text-amber-700">${Number(mov.llevada).toLocaleString('es-ES')}</span>
                                    </p>
                                  )}
                                  {(mov.departamento || mov.recibido_por || mov.consumido_por) && (
                                    <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                      {mov.departamento && <>Zona: <span className="font-semibold text-yeikar-secondary">{labelDepartamento(mov.departamento)}</span></>}
                                      {mov.departamento && (mov.recibido_por || mov.consumido_por) && ' · '}
                                      {mov.recibido_por && <>Trajo: <span className="font-semibold text-yeikar-secondary">{mov.recibido_por}</span></>}
                                      {mov.recibido_por && mov.consumido_por && ' · '}
                                      {mov.consumido_por && <>Consumió: <span className="font-semibold text-yeikar-secondary">{mov.consumido_por}</span></>}
                                    </p>
                                  )}
                                  {mov.tipo === 'ENTRADA' && mov.costo_unitario != null && (() => {
                                    const cant = Number(mov.cantidad) || 0;
                                    const costo = Number(mov.costo_unitario) || 0;
                                    const llev = Number(mov.llevada) || 0;
                                    const total = cant * costo + llev;
                                    const realUnidad = cant > 0 ? costo + llev / cant : costo;
                                    return (
                                      <div className="flex items-center justify-between bg-white/50 border border-yeikar-secondary-light/10 rounded-lg px-2.5 py-1.5 mt-1">
                                        <span className="text-[10px] font-bold uppercase tracking-wide text-yeikar-neutral/40">
                                          Total compra{llev > 0 && <> · real/u <span className="font-mono">${realUnidad.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</span></>}
                                        </span>
                                        <span className="font-mono font-bold text-sm text-yeikar-secondary">${total.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</span>
                                      </div>
                                    );
                                  })()}
                                  {(mov.proveedor_nombre || mov.cliente_nombre) && (
                                    <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                      {mov.proveedor_nombre && <>Proveedor: <span className="font-semibold text-yeikar-secondary">{mov.proveedor_nombre}</span></>}
                                      {mov.proveedor_nombre && mov.cliente_nombre && ' · '}
                                      {mov.cliente_nombre && <>Cliente: <span className="font-semibold text-yeikar-secondary">{mov.cliente_nombre}</span></>}
                                    </p>
                                  )}
                                  {mov.observaciones && (
                                    <p className="text-[11px] text-yeikar-neutral/50 italic mt-1 bg-white/40 p-1.5 rounded border border-yeikar-secondary-light/5">
                                      {mov.observaciones}
                                    </p>
                                  )}
                                  {mov.tipo === 'ENTRADA' && !mov.referencia_tipo && (
                                    <div className="flex justify-end gap-2 mt-2 pt-2 border-t border-yeikar-secondary-light/10">
                                      <button
                                        type="button"
                                        onClick={() => abrirEdicionMovimiento(mov)}
                                        className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wide text-yeikar-secondary bg-yeikar-tertiary/50 hover:bg-yeikar-tertiary transition-colors"
                                      >
                                        Editar
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => abrirAnulacionMovimiento(mov)}
                                        className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wide text-red-600 bg-red-50 hover:bg-red-100 transition-colors"
                                      >
                                        Anular
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </motion.div>
            </div>
          );
        })()}

        {/* ================= MODAL DETALLE DE PRODUCTO (misma UI que insumos) ================= */}
        {(tab === 'productos' || tab === 'plasticos' || tab === 'exhibicion') && selectedProductoId && productoSeleccionado && (() => {
          const { filas: filasStockProd, c: stockProd, low: stockLow } = productoStock(productoSeleccionado);
          const esExh = tab === 'exhibicion';
          const monCod = productoSeleccionado?.moneda?.codigo ?? 'COP';
          const tabsProd = (
            esExh
              ? [{ key: 'movimiento', label: 'Movimiento' }, { key: 'historial', label: 'Historial' }]
              : [{ key: 'movimiento', label: 'Movimiento' }, { key: 'editar', label: 'Editar producto' }, { key: 'historial', label: 'Historial' }]
          ) as { key: 'movimiento' | 'editar' | 'historial'; label: string }[];
          return (
          <div
            className="fixed inset-0 z-50 bg-yeikar-secondary/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
            onClick={() => setSelectedProductoId(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl shadow-xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-yeikar-secondary-light/10"
            >
              {/* Encabezado con resumen del producto */}
              <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 pt-5 pb-4 relative">
                <button
                  onClick={() => setSelectedProductoId(null)}
                  className="absolute right-4 top-4 p-1.5 rounded-lg hover:bg-white/15 transition-colors"
                  aria-label="Cerrar"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
                <span className="text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-white/60">
                  {esExh ? 'Detalle de pieza' : 'Detalle de producto'}
                </span>
                <h3 className="font-headline font-black text-xl truncate pr-10" title={productoSeleccionado.nombre}>
                  {productoSeleccionado.nombre}
                </h3>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                    <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Stock actual</p>
                    <p className={`font-mono font-bold text-lg leading-tight ${stockLow ? 'text-amber-300' : 'text-white'}`}>
                      {stockProd.toLocaleString('es-ES')}
                    </p>
                    {filasStockProd.length > 1 && (
                      <p
                        className="text-[9px] font-mono text-white/60 leading-tight truncate"
                        title={filasStockProd.map((f) => `${f.ubicacion_nombre}: ${(parseFloat(String(f.cantidad)) || 0).toLocaleString('es-ES')}`).join(' · ')}
                      >
                        {filasStockProd.map((f) => `${f.ubicacion_nombre}: ${(parseFloat(String(f.cantidad)) || 0).toLocaleString('es-ES')}`).join(' · ')}
                      </p>
                    )}
                  </div>
                  <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                    <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Precio</p>
                    <p className="font-mono font-bold text-lg leading-tight text-white">
                      {simboloMonedaProducto(productoSeleccionado)}{Number(productoSeleccionado.precio_venta_base ?? 0).toLocaleString('es-ES')}
                      <span className="text-xs font-normal text-white/70"> {monCod}</span>
                    </p>
                  </div>
                  <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                    {esExh ? (
                      <>
                        <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Costo</p>
                        <p className="font-mono font-bold text-lg leading-tight text-white">
                          {simboloMonedaProducto(productoSeleccionado)}{Number(productoSeleccionado.precio_costo_base ?? 0).toLocaleString('es-ES')}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Stock mín.</p>
                        <p className="font-mono font-bold text-lg leading-tight text-white">
                          {Number(productoSeleccionado.stock_minimo ?? 8).toLocaleString('es-ES')}
                        </p>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Tabs */}
              <div className="px-6 pt-4">
                <div className="flex gap-1 p-1 bg-yeikar-tertiary/40 rounded-2xl">
                  {tabsProd.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setDetalleTabProducto(t.key)}
                      className={`flex-1 py-2 rounded-xl text-[11px] font-headline font-black uppercase tracking-wider transition-all ${
                        detalleTabProducto === t.key
                          ? 'bg-white shadow text-yeikar-secondary'
                          : 'text-yeikar-neutral/45 hover:text-yeikar-secondary'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Cuerpo */}
              <div className="flex-1 overflow-y-auto p-6">
              {productoSeleccionado.fotos?.[0]?.url && (
                <img
                  src={productoSeleccionado.fotos[0].url}
                  alt={productoSeleccionado.nombre}
                  title="Clic para ampliar"
                  onClick={() => setFotoGrande(productoSeleccionado.fotos?.[0]?.url ?? null)}
                  className="w-full max-h-[50vh] min-h-[280px] object-contain bg-yeikar-tertiary/30 rounded-2xl border border-yeikar-secondary-light/15 mb-4 cursor-zoom-in"
                />
              )}
              {fotoGrande && (
                <div
                  className="fixed inset-0 z-[70] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
                  onClick={() => setFotoGrande(null)}
                >
                  <img
                    src={fotoGrande}
                    alt="Foto ampliada"
                    className="max-w-full max-h-full object-contain rounded-xl"
                  />
                </div>
              )}

            {tab === 'exhibicion' && (() => {
              const stockPieza = (stockExhPorProducto.get(productoSeleccionado.id) ?? [])
                .reduce((a, f) => a + (parseFloat(String(f.cantidad)) || 0), 0);
              const retrabajoAbierto = retrabajoDePieza(productoSeleccionado.id);
              return (
                <div className="space-y-2 mb-4">
                  {retrabajoAbierto && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
                      EN RETRABAJO (orden #{retrabajoAbierto.id}) — la pieza está en el taller y vuelve al showroom al finalizar. No se puede vender mientras tanto.
                      {retrabajoAbierto.observaciones ? ` · ${retrabajoAbierto.observaciones}` : ''}
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setProducirPieza({ producto_id: productoSeleccionado.id, nombre: productoSeleccionado.nombre })}
                      className="py-2 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-xs transition-colors"
                    >
                      Orden de Producción
                    </button>
                    <button
                      onClick={() => abrirRetrabajoModal(productoSeleccionado)}
                      disabled={!!retrabajoAbierto || stockPieza < 1}
                      className="py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold font-headline text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      title={
                        retrabajoAbierto
                          ? `Ya hay un retrabajo abierto (orden #${retrabajoAbierto.id})`
                          : stockPieza < 1
                            ? 'La pieza no está en stock: se retrabaja una pieza ya fabricada'
                            : 'Retocar esta pieza (cambio de color, retapizado…): sale del showroom y vuelve con su costo + el retoque'
                      }
                    >
                      {retrabajoAbierto ? 'Retrabajo en curso' : 'Retrabajo'}
                    </button>
                    <button
                      onClick={() => venderPieza(productoSeleccionado.id)}
                      className="py-2 bg-white hover:bg-yeikar-tertiary/40 text-yeikar-secondary border border-yeikar-secondary-light/20 rounded-xl font-bold font-headline text-xs transition-colors"
                    >
                      Vender
                    </button>
                    <button
                      onClick={() => abrirEditarPieza(productoSeleccionado)}
                      className="py-2 bg-white hover:bg-yeikar-tertiary/40 text-yeikar-secondary border border-yeikar-secondary-light/20 rounded-xl font-bold font-headline text-xs transition-colors"
                      title="Editar nombre, precio, costo y foto (el stock se mueve con producción/ventas)"
                    >
                      Editar
                    </button>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`¿Dar de baja "${productoSeleccionado.nombre}"? Desaparecerá del listado (el historial de ventas queda intacto).`)) return;
                        try {
                          await productosService.actualizarProducto(productoSeleccionado.id, { activo: false });
                          setSelectedProductoId(null);
                          fetchProductos();
                          toast.success('Pieza dada de baja.');
                        } catch (error: any) {
                          toast.error(extractErrorMessage(error, 'No se pudo dar de baja la pieza.'));
                        }
                      }}
                      className="py-2 bg-white hover:bg-red-50 text-red-500 border border-red-200 rounded-xl font-bold font-headline text-xs transition-colors col-span-2"
                      title="Quitar la pieza del listado sin borrar su historial"
                    >
                      Borrar
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* ── TAB: Registrar movimiento ── */}
            {detalleTabProducto === 'movimiento' && (
              esExh ? (
                <p className="text-[11px] text-yeikar-neutral/60 bg-yeikar-tertiary/30 border border-yeikar-secondary-light/10 rounded-xl px-4 py-3">
                  Las piezas de exhibición no llevan movimientos manuales: entran solas al producirse y salen con la venta (al agotarse se dan de baja solas). El historial abajo muestra esos movimientos.
                </p>
              ) : (
              <form aria-label="Movimiento de producto" onSubmit={handleRegisterMovementProducto} className="space-y-4">
                {/* Tipo de movimiento (botones, igual que insumos) */}
                <div>
                  <label className="text-xs font-bold text-yeikar-secondary mb-1.5 block">Tipo de movimiento</label>
                  <div className="grid grid-cols-5 gap-1.5">
                    {TIPOS_MOVIMIENTO.map((t) => {
                      const activo = movProducto.tipo === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          title={HINTS_TIPO[t] || t}
                          onClick={() => setMovProducto((p) => ({ ...p, tipo: t }))}
                          className={`py-2 rounded-xl border text-[10px] font-headline font-black uppercase tracking-wide transition-all ${
                            activo
                              ? `${TIPO_BTN_ACTIVO[t] || 'bg-yeikar-secondary border-yeikar-secondary'} text-white shadow-sm`
                              : 'bg-white border-yeikar-secondary-light/15 text-yeikar-neutral/50 hover:border-yeikar-secondary-light/40 hover:text-yeikar-secondary'
                          }`}
                        >
                          {t}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-yeikar-neutral/50 mt-2">{HINTS_TIPO[movProducto.tipo]}</p>
                </div>

                {/* Fecha real del movimiento: por defecto HOY; admite un día anterior */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">
                    Fecha <span className="text-yeikar-neutral/40 font-normal">(por defecto hoy · cámbiala si el movimiento fue otro día)</span>
                  </label>
                  <input
                    type="date"
                    max={hoyVE()}
                    value={movProducto.fecha}
                    onChange={(e) => setMovProducto(p => ({ ...p, fecha: e.target.value }))}
                    className={inputCls}
                  />
                  {movProducto.fecha && movProducto.fecha !== hoyVE() && (
                    <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      Se registrará con fecha anterior. El historial y el libro de entradas usarán ese día.
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">Ubicación / Almacén</label>
                  <SearchSelect
                    value={movProducto.ubicacion_id}
                    onChange={(v) => setMovProducto(p => ({ ...p, ubicacion_id: String(v) }))}
                    options={ubicaciones.map((u) => ({ value: u.id, label: u.nombre }))}
                    placeholder="Seleccione..."
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">Cantidad</label>
                  <input aria-label="Cantidad" type="number" step="0.01" min="0.01" required placeholder="0.00" value={movProducto.cantidad} onChange={(e) => setMovProducto(p => ({ ...p, cantidad: e.target.value }))} className={inputCls} />
                </div>
                </div>
                {(movProducto.tipo === 'ENTRADA' || movProducto.tipo === 'DEVOLUCION') && (
                  <div className="space-y-3 bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-2xl p-4">
                    <p className="text-[10px] font-mono font-bold uppercase tracking-[0.15em] text-yeikar-neutral/45">Datos de la compra · opcional</p>
                    <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">
                        {productoSeleccionado?.es_reventa
                          ? <>Precio Unitario (Lista) <span className="text-yeikar-neutral/40 font-normal">(en {productoSeleccionado?.moneda?.codigo ?? 'COP'} · actualiza el precio al instante)</span></>
                          : <>Costo Unitario <span className="text-yeikar-neutral/40 font-normal">(valoriza el stock; no toca el costo del catálogo)</span></>}
                      </label>
                      <MontoInput aria-label="Precio unitario" min="0" placeholder="0.00" value={movProducto.costo_unitario} onChange={(v) => setMovProducto(p => ({ ...p, costo_unitario: v }))} className={inputCls} />
                    </div>

                    {/* "La llevada": flete/aduana */}
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">
                        La Llevada <span className="text-yeikar-neutral/40 font-normal">(flete — genera gasto)</span>
                      </label>
                      <MontoInput aria-label="Flete total" min="0" placeholder="0.00" value={movProducto.llevada} onChange={(v) => setMovProducto(p => ({ ...p, llevada: v }))} className={inputCls} />
                    </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                    {/* Proveedor: dónde se compró (opcional, texto libre) */}
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">
                        Proveedor <span className="text-yeikar-neutral/40 font-normal">(dónde compró)</span>
                      </label>
                      <input
                        type="text"
                        value={movProducto.proveedor_nombre}
                        onChange={(e) => setMovProducto(p => ({ ...p, proveedor_nombre: e.target.value }))}
                        placeholder="Ej. Distribuidora Maderas C.A."
                        className={inputCls.replace('font-mono', '')}
                      />
                    </div>

                    {/* Cliente: producto comprado para un cliente específico (opcional, texto libre) */}
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">
                        Cliente <span className="text-yeikar-neutral/40 font-normal">(comprado para)</span>
                      </label>
                      <input
                        type="text"
                        value={movProducto.cliente_nombre}
                        onChange={(e) => setMovProducto(p => ({ ...p, cliente_nombre: e.target.value }))}
                        placeholder="Ej. Cliente sin registrar"
                        className={inputCls.replace('font-mono', '')}
                      />
                    </div>
                    </div>

                    {movProducto.tipo === 'ENTRADA' && parseFloat(movProducto.costo_unitario || '0') > 0 && (
                      <div className="space-y-2 pt-1 border-t border-yeikar-secondary-light/10">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-bold text-yeikar-secondary">
                            % Descuento por pago completo / al mayor
                          </label>
                          <span className="text-[10px] text-yeikar-neutral/40">Opcional</span>
                        </div>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.1"
                            placeholder="Ej: 10"
                            value={movProducto.descuento_porcentaje}
                            onChange={(e) => setMovProducto(p => ({ ...p, descuento_porcentaje: e.target.value }))}
                            className={`${inputCls} pr-8`}
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-yeikar-neutral/40">%</span>
                        </div>

                        {parseFloat(movProducto.descuento_porcentaje || '0') > 0 && (() => {
                          const bruto = parseFloat(movProducto.costo_unitario || '0') || 0;
                          const desc = parseFloat(movProducto.descuento_porcentaje || '0') || 0;
                          const montoDesc = (bruto * desc) / 100;
                          const neto = Math.max(0, bruto - montoDesc);
                          const cod = productoSeleccionado?.moneda?.codigo ?? 'COP';
                          return (
                            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2 text-[11px] space-y-1 text-emerald-900">
                              <div className="flex justify-between">
                                <span>Precio lista:</span>
                                <span className="font-mono">${bruto.toLocaleString('es-CO', { minimumFractionDigits: 2 })} {cod}</span>
                              </div>
                              <div className="flex justify-between text-emerald-700 font-semibold">
                                <span>Descuento ({desc}%):</span>
                                <span className="font-mono">-${montoDesc.toLocaleString('es-CO', { minimumFractionDigits: 2 })} {cod}</span>
                              </div>
                              <div className="flex justify-between font-bold border-t border-emerald-200 pt-1 text-emerald-950">
                                <span>Costo neto a registrar:</span>
                                <span className="font-mono">${neto.toLocaleString('es-CO', { minimumFractionDigits: 2 })} {cod}</span>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                )}
                {/* Pago: SIEMPRE visible al elegir ENTRADA, antes de digitar
                    cantidad o costo (plásticos y reventa usan este form). */}
                {movProducto.tipo === 'ENTRADA' && (() => {
                  const refMid = Number(productoSeleccionado?.moneda_id ?? MONEDA_BASE_ID);
                  const { cuentaId, monedaId } = parsePagoKey(movProducto.pagado_desde_metodo_caja_id);
                  const pagoMid = monedaId ?? refMid;
                  const pagoCod = codMonedaDe(pagoMid);
                  const refCod = codMonedaDe(refMid);
                  // Tasa manual si las monedas difieren
                  const necesitaTasa = !!cuentaId && pagoMid !== refMid;
                  const par = resolverParMonedas(refCod, pagoCod);
                  const tasaNum = parseFloat(movProducto.tasa_pago || '0') || 0;
                  const bruto = parseFloat(movProducto.costo_unitario || '0') || 0;
                  const desc = parseFloat(movProducto.descuento_porcentaje || '0') || 0;
                  const costoNetoUnit = Math.round(Math.max(0, bruto * (1 - desc / 100)) * 100) / 100;
                  const cantProd = parseFloat(movProducto.cantidad || '0') || 0;
                  const totalRef = costoNetoUnit * cantProd;
                  const totalCompra = Math.round((totalRef + (Number(movProducto.llevada) || 0)) * 100) / 100;
                  const deduc = !cuentaId ? 0
                    : pagosExtraProducto.length > 0 ? Number(montoPrincipalProducto) || 0
                    : convertirMonedaHumana(totalCompra, refCod, pagoCod, tasaNum);
                  return (
                    <>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          ¿Se pagó esta entrada? <span className="text-yeikar-neutral/40 font-normal">(elige la cuenta; si no, queda fiada)</span>
                        </label>
                        <SearchSelect
                          value={movProducto.pagado_desde_metodo_caja_id}
                          onChange={(v) => setMovProducto(p => ({ ...p, pagado_desde_metodo_caja_id: String(v), tasa_pago: '' }))}
                          options={[
                            { value: '', label: 'No se pagó — quedó fiada al proveedor' },
                            ...cuentasPago.map((c) => ({ value: c.key, label: `Sí, desde ${c.nombre} · ${c.codigo}` })),
                          ]}
                          placeholder="Elige la cuenta si se pagó..."
                        />
                      </div>
                      {!cuentaId && totalCompra > 0 && (
                        <div className="space-y-1.5">
                          <p className="text-[11px] text-red-600/80 bg-red-50/70 border border-red-100 rounded-lg px-3 py-2">
                            Se registrará una deuda de ≈ <b>${totalCompra.toLocaleString('es-CO')} {refCod}</b>
                            {' '}(compra + llevada) en <b>Egresos y Gastos → Por Pagar</b>.
                          </p>
                          {!movProducto.proveedor_nombre && (
                            <p className="text-[11px] font-bold text-red-600">
                              Al fiar es obligatorio indicar el proveedor (campo de arriba).
                            </p>
                          )}
                        </div>
                      )}
                      {!cuentaId && cantProd <= 0 && (
                        <p className="text-[11px] text-yeikar-neutral/60 bg-white/70 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                          Escribe la cantidad de la entrada. Si no se pagó, la deuda se calcula con el costo unitario × cantidad.
                        </p>
                      )}
                      {!cuentaId && cantProd > 0 && totalCompra <= 0 && (
                        <p className="text-[11px] text-yeikar-neutral/60 bg-white/70 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                          Sin costo unitario no hay deuda que registrar: la entrada solo suma stock.
                        </p>
                      )}
                      {cuentaId && necesitaTasa && (
                        <div className="space-y-1">
                          <label className="text-xs font-bold text-yeikar-secondary">
                            Tasa de cambio * <span className="text-yeikar-neutral/40 font-normal">({par.label})</span>
                          </label>
                          <input type="number" step="any" min="0" required value={movProducto.tasa_pago} onChange={(e) => setMovProducto(p => ({ ...p, tasa_pago: e.target.value }))} placeholder={`Ej: ${par.placeholder}`} className={inputCls} />
                        </div>
                      )}
                      {!!cuentaId && (
                        <p className="text-[11px] text-yeikar-neutral/70 bg-emerald-50/70 border border-emerald-100 rounded-lg px-3 py-2">
                          Se descontarán ≈ <b>{deduc.toLocaleString('es-CO', { maximumFractionDigits: 2 })} {pagoCod}</b> desde <b>{cuentasPago.find((c) => c.key === movProducto.pagado_desde_metodo_caja_id)?.nombre}</b>
                          {necesitaTasa && tasaNum <= 0 ? ' · falta la tasa' : ''}
                        </p>
                      )}
                      {!!cuentaId && (
                        <div className="space-y-2">
                          {pagosExtraProducto.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                const inicial = pagoMid === refMid
                                  ? totalCompra
                                  : (tasaNum > 0 ? convertirMonedaHumana(totalCompra, refCod, pagoCod, tasaNum) : 0);
                                setMontoPrincipalProducto(String(Math.round(inicial * 100) / 100));
                                setPagosExtraProducto([{ key: '', monto: '', tasa: '', fecha: '' }]);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50/80 px-3 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-100 transition-colors"
                            >
                              + Se pagó parte con otra cuenta / método
                            </button>
                          ) : (() => {
                            const principalNum = parseFloat(montoPrincipalProducto || '0') || 0;
                            const equivPrincipal = pagoMid === refMid
                              ? principalNum
                              : (tasaNum > 0 ? convertirMonedaHumana(principalNum, pagoCod, refCod, tasaNum) : 0);
                            return (
                              <>
                                <div className="rounded-xl border border-yeikar-secondary-light/15 bg-white/70 p-3 space-y-1">
                                  <label className="text-[10px] font-bold text-yeikar-neutral/60 uppercase tracking-wider">
                                    ¿Cuánto sale de {cuentasPago.find((c) => c.key === movProducto.pagado_desde_metodo_caja_id)?.nombre ?? 'la cuenta principal'}? ({pagoCod})
                                  </label>
                                  <input
                                    type="number" step="0.01" min="0"
                                    aria-label={`Monto de la cuenta principal (${pagoCod})`}
                                    value={montoPrincipalProducto}
                                    onChange={(e) => setMontoPrincipalProducto(e.target.value)}
                                    placeholder="0.00"
                                    className={inputCls}
                                  />
                                  {pagoMid !== refMid && (
                                    <p className="text-[10px] font-mono text-yeikar-neutral/50">
                                      ≈ {equivPrincipal.toLocaleString('es-CO', { maximumFractionDigits: 2 })} {refCod}
                                      {tasaNum > 0 ? ` · tasa ${tasaNum.toLocaleString('es-CO')}` : ' · falta la tasa'}
                                    </p>
                                  )}
                                </div>
                                <PagosMixtosEditor
                                  filas={pagosExtraProducto}
                                  cuentas={cuentasPago.map((c) => ({ key: c.key, label: c.nombre, monedaId: c.monedaId ?? 1, codigo: c.codigo }))}
                                  codigoDestino={refCod}
                                  totalDestino={totalCompra}
                                  tolerancia={toleranciaPagos([
                                    { key: movProducto.pagado_desde_metodo_caja_id, tasa: movProducto.tasa_pago }, ...pagosExtraProducto,
                                  ], cuentasPago.map((c) => ({ key: c.key, label: c.nombre, monedaId: c.monedaId ?? 1, codigo: c.codigo })), refCod)}
                                  exigirCuadre
                                  equivalentePrincipal={equivPrincipal}
                                  onChange={setPagosExtraProducto}
                                />
                              </>
                            );
                          })()}
                        </div>
                      )}
                    </>
                  );
                })()}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">Observaciones</label>
                  <textarea rows={2} placeholder="Detalle o referencia..." value={movProducto.observaciones} onChange={(e) => setMovProducto(p => ({ ...p, observaciones: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl p-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary" />
                </div>
                <button
                  type="submit"
                  disabled={savingMovProd}
                  className="w-full py-3 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50 shadow-gold"
                >
                  {savingMovProd ? 'Registrando...' : 'Registrar Movimiento'}
                </button>
              </form>
              ))}

              {/* ── TAB: Editar producto ── */}
              {detalleTabProducto === 'editar' && (
                <form onSubmit={handleSaveProducto} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-yeikar-secondary">Nombre</label>
                    <input type="text" required value={editProducto.nombre} onChange={(e) => setEditProducto((p) => ({ ...p, nombre: e.target.value }))} className={inputCls.replace('font-mono', '')} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-yeikar-secondary">Código</label>
                    <input type="text" value={editProducto.codigo} onChange={(e) => setEditProducto((p) => ({ ...p, codigo: e.target.value }))} className={inputCls} placeholder="Ej. 042-3794-4" />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">Precio venta ({monCod})</label>
                      <MontoInput min="0" value={editProducto.precio_venta_base} onChange={(v) => setEditProducto((p) => ({ ...p, precio_venta_base: v }))} className={inputCls} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">Costo ({monCod})</label>
                      <MontoInput min="0" value={editProducto.precio_costo_base} onChange={(v) => setEditProducto((p) => ({ ...p, precio_costo_base: v }))} className={inputCls} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">Stock Mínimo</label>
                      <input type="number" min="0" step="1" value={editProducto.stock_minimo} onChange={(e) => setEditProducto((p) => ({ ...p, stock_minimo: e.target.value }))} className={inputCls} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">Categoría</label>
                      <SearchSelect
                        value={editProducto.categoria_inventario_id}
                        onChange={(v) => setEditProducto((p) => ({ ...p, categoria_inventario_id: String(v) }))}
                        options={[{ value: '', label: 'Sin categoría' }, ...categoriasProducto.map((c) => ({ value: c.id, label: etiquetaCategoria(c, categoriasProducto) }))]}
                        placeholder="Sin categoría..."
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={savingEditProd}
                    className="w-full py-2.5 bg-yeikar-secondary hover:bg-yeikar-secondary-light text-white rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50"
                  >
                    {savingEditProd ? 'Guardando...' : 'Guardar Cambios'}
                  </button>
                </form>
              )}

              {/* ── TAB: Historial (kardex) ── */}
              {detalleTabProducto === 'historial' && (
              <div>
                <span className="text-xs font-headline font-black uppercase tracking-wider text-yeikar-secondary">Historial</span>
                {loadingKardexProducto ? (
                  <div className="flex flex-col items-center justify-center py-8 space-y-3">
                    <div className="w-8 h-8 border-4 border-yeikar-primary border-t-transparent rounded-full animate-spin"></div>
                    <p className="text-xs text-yeikar-neutral/50 font-mono">Cargando historial...</p>
                  </div>
                ) : (
                  <div className="mt-3 space-y-3">
                    {kardexProducto.length === 0 ? (
                      <p className="text-xs text-yeikar-neutral/40 italic text-center py-4">No se registran movimientos para este producto.</p>
                    ) : (
                      kardexProducto.map((mov) => {
                        const isEntry = mov.tipo === 'ENTRADA' || mov.tipo === 'DEVOLUCION';
                        const isAdjustment = mov.tipo === 'AJUSTE';
                        return (
                          <div key={mov.id} className="bg-yeikar-tertiary/10 border border-yeikar-secondary-light/5 rounded-xl p-3 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className={`font-bold uppercase tracking-wider text-[10px] px-2 py-0.5 rounded border ${
                                isAdjustment ? 'bg-slate-50 text-slate-700 border-slate-200' : isEntry ? 'bg-green-50 text-green-700 border-green-200' : 'bg-red-50 text-red-700 border-red-200'
                              }`}>
                                {mov.tipo}
                              </span>
                              <span className="font-mono text-[10px] text-yeikar-neutral/40">
                                {mov.fecha ? new Date(mov.fecha).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}
                              </span>
                            </div>
                            <div className="flex items-baseline justify-between mt-1.5">
                              <span className="text-yeikar-neutral/60 font-medium">Cantidad:</span>
                              <span className={`font-mono font-bold text-sm ${isEntry ? 'text-green-600' : 'text-yeikar-secondary'}`}>
                                {isEntry ? '+' : isAdjustment ? '' : '-'}{parseFloat(mov.cantidad.toString()).toLocaleString('es-ES')}
                              </span>
                            </div>
                            {mov.costo_unitario != null && isEntry && (
                              <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                Precio: <span className="font-mono font-semibold">${Number(mov.costo_unitario).toLocaleString('es-ES')}</span>
                              </p>
                            )}
                            {mov.llevada != null && Number(mov.llevada) > 0 && (
                              <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                Llevada (flete): <span className="font-mono font-semibold text-amber-700">${Number(mov.llevada).toLocaleString('es-ES')}</span>
                              </p>
                            )}
                            {(mov.proveedor_nombre || mov.cliente_nombre) && (
                              <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                {mov.proveedor_nombre && <>Proveedor: <span className="font-semibold text-yeikar-secondary">{mov.proveedor_nombre}</span></>}
                                {mov.proveedor_nombre && mov.cliente_nombre && ' · '}
                                {mov.cliente_nombre && <>Cliente: <span className="font-semibold text-yeikar-secondary">{mov.cliente_nombre}</span></>}
                              </p>
                            )}
                            {mov.observaciones && (
                              <p className="text-[11px] text-yeikar-neutral/50 italic mt-1 bg-white/40 p-1.5 rounded border border-yeikar-secondary-light/5">
                                {mov.observaciones}
                              </p>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
              )}
            </div>
            </motion.div>
          </div>
          );
        })()}
        {/* ================= MODAL DETALLE DE CRUDO (misma UI que insumos) ================= */}
        {tab === 'crudo' && selectedCrudoId && crudoSeleccionado && (() => {
          const ubiCrudo = ubicaciones.find(u => u.id === crudoSeleccionado.ubicacion_id)?.nombre ?? '—';
          const tabsCrudo = [
            { key: 'movimiento', label: 'Movimiento' },
            { key: 'editar', label: 'Editar ítem' },
            { key: 'historial', label: 'Historial' },
          ] as const;
          return (
          <div
            className="fixed inset-0 z-50 bg-yeikar-secondary/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
            onClick={() => setSelectedCrudoId(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl shadow-xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-yeikar-secondary-light/10"
            >
              {/* Encabezado con resumen del ítem */}
              <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 pt-5 pb-4 relative">
                <button
                  onClick={() => setSelectedCrudoId(null)}
                  className="absolute right-4 top-4 p-1.5 rounded-lg hover:bg-white/15 transition-colors"
                  aria-label="Cerrar"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
                <span className="text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-white/60">Detalle de crudo</span>
                <h3 className="font-headline font-black text-xl truncate pr-10" title={crudoSeleccionado.nombre}>
                  {crudoSeleccionado.nombre}
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                    <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Stock actual</p>
                    <p className="font-mono font-bold text-lg leading-tight text-white">{Number(crudoSeleccionado.cantidad).toLocaleString('es-ES')}</p>
                  </div>
                  <div className="bg-white/10 border border-white/10 rounded-xl px-3 py-2">
                    <p className="text-[9px] font-mono uppercase tracking-wider text-white/60">Ubicación</p>
                    <p className="font-headline font-bold text-sm leading-tight text-white truncate pt-1">{ubiCrudo}</p>
                  </div>
                </div>
              </div>

              {/* Tabs */}
              <div className="px-6 pt-4">
                <div className="flex gap-1 p-1 bg-yeikar-tertiary/40 rounded-2xl">
                  {tabsCrudo.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setDetalleTabCrudo(t.key)}
                      className={`flex-1 py-2 rounded-xl text-[11px] font-headline font-black uppercase tracking-wider transition-all ${
                        detalleTabCrudo === t.key
                          ? 'bg-white shadow text-yeikar-secondary'
                          : 'text-yeikar-neutral/45 hover:text-yeikar-secondary'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Cuerpo */}
              <div className="flex-1 overflow-y-auto p-6">
              {/* ── TAB: Registrar movimiento ── */}
              {detalleTabCrudo === 'movimiento' && (
              <form onSubmit={handleRegisterMovementCrudo} className="space-y-4">
                {/* Tipo de movimiento (botones, igual que insumos) */}
                <div>
                  <label className="text-xs font-bold text-yeikar-secondary mb-1.5 block">Tipo de movimiento</label>
                  <div className="grid grid-cols-5 gap-1.5">
                    {TIPOS_MOVIMIENTO.map((t) => {
                      const activo = movCrudo.tipo === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          title={HINTS_TIPO[t] || t}
                          onClick={() => setMovCrudo((p) => ({ ...p, tipo: t }))}
                          className={`py-2 rounded-xl border text-[10px] font-headline font-black uppercase tracking-wide transition-all ${
                            activo
                              ? `${TIPO_BTN_ACTIVO[t] || 'bg-yeikar-secondary border-yeikar-secondary'} text-white shadow-sm`
                              : 'bg-white border-yeikar-secondary-light/15 text-yeikar-neutral/50 hover:border-yeikar-secondary-light/40 hover:text-yeikar-secondary'
                          }`}
                        >
                          {t}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-yeikar-neutral/50 mt-2">{HINTS_TIPO[movCrudo.tipo]}</p>
                </div>

                {/* Fecha real del movimiento: por defecto HOY; admite un día anterior */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">
                    Fecha <span className="text-yeikar-neutral/40 font-normal">(por defecto hoy · cámbiala si el movimiento fue otro día)</span>
                  </label>
                  <input
                    type="date"
                    max={hoyVE()}
                    value={movCrudo.fecha}
                    onChange={(e) => setMovCrudo(p => ({ ...p, fecha: e.target.value }))}
                    className={inputCls}
                  />
                  {movCrudo.fecha && movCrudo.fecha !== hoyVE() && (
                    <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      Se registrará con fecha anterior. El historial y el libro de entradas usarán ese día.
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">Cantidad</label>
                  <input type="number" step="0.01" min="0.01" required placeholder="0.00" value={movCrudo.cantidad} onChange={(e) => setMovCrudo(p => ({ ...p, cantidad: e.target.value }))} className={inputCls} />
                </div>
                {movCrudo.tipo === 'AJUSTE' && (
                  <p className="text-[11px] text-yeikar-neutral/60 bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                    El ajuste fija el stock al valor digitado (inventario físico).
                  </p>
                )}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">Observaciones</label>
                  <textarea rows={2} placeholder="Detalle o referencia..." value={movCrudo.observaciones} onChange={(e) => setMovCrudo(p => ({ ...p, observaciones: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl p-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary" />
                </div>
                <button
                  type="submit"
                  disabled={savingMovCrudo}
                  className="w-full py-3 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50 shadow-gold"
                >
                  {savingMovCrudo ? 'Registrando...' : 'Registrar Movimiento'}
                </button>
              </form>
              )}

              {/* ── TAB: Editar ítem ── */}
              {detalleTabCrudo === 'editar' && (
                <form onSubmit={handleSaveCrudo} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-yeikar-secondary">Nombre</label>
                    <input type="text" required value={editCrudo.nombre} onChange={(e) => setEditCrudo((p) => ({ ...p, nombre: e.target.value }))} className={inputCls.replace('font-mono', '')} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-yeikar-secondary">Foto de referencia <span className="text-yeikar-neutral/40 font-normal">(se comprime sola)</span></label>
                    <div className="flex items-center gap-3">
                      {fotoEditCrudoPreview ? (
                        <img src={fotoEditCrudoPreview} alt="Vista previa" className="w-24 h-24 rounded-lg object-cover border border-yeikar-secondary-light/15 shrink-0" />
                      ) : crudoSeleccionado.foto_url ? (
                        <img src={crudoSeleccionado.foto_url} alt={crudoSeleccionado.nombre} className="w-24 h-24 rounded-lg object-cover border border-yeikar-secondary-light/15 shrink-0" />
                      ) : (
                        <span className="w-16 h-16 rounded-lg bg-yeikar-tertiary flex items-center justify-center text-yeikar-secondary/40 text-[10px] font-bold shrink-0">SIN FOTO</span>
                      )}
                      <div className="flex flex-col gap-2 flex-1">
                        <button
                          type="button"
                          onClick={() => fotoEditCrudoCameraRef.current?.click()}
                          className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h2l1-2h8l1 2h2a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><circle cx="12" cy="13" r="3" /></svg>
                          Tomar foto
                        </button>
                        <button
                          type="button"
                          onClick={() => fotoEditCrudoGalleryRef.current?.click()}
                          className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                          Desde galería
                        </button>
                      </div>
                      <input ref={fotoEditCrudoCameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleFotoEditCrudo} />
                      <input ref={fotoEditCrudoGalleryRef} type="file" accept="image/*" className="hidden" onChange={handleFotoEditCrudo} />
                    </div>
                    <p className="text-[11px] text-yeikar-neutral/50 mt-1">
                      {fotoEditCrudo ? fotoEditCrudo.name : 'Opcional: elige una imagen para reemplazar la actual.'}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-yeikar-secondary">Ubicación / Almacén</label>
                    <SearchSelect
                      value={editCrudo.ubicacion_id}
                      onChange={(v) => setEditCrudo((p) => ({ ...p, ubicacion_id: String(v) }))}
                      options={ubicaciones.map((u) => ({ value: u.id, label: u.nombre }))}
                      placeholder="Seleccione..."
                    />
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] font-semibold text-yeikar-neutral/50 uppercase">Estado:</span>
                    {([['activo', 'Activo'], ['inactivo', 'Inactivo']] as const).map(([valor, etiqueta]) => {
                      const esActivo = valor === 'activo';
                      const sel = editCrudo.activo === esActivo;
                      return (
                        <button
                          key={valor}
                          type="button"
                          onClick={() => setEditCrudo((p) => ({ ...p, activo: esActivo }))}
                          className={`text-[10px] font-bold px-2 py-1 rounded-lg border transition-colors ${
                            sel
                              ? 'bg-yeikar-primary text-yeikar-neutral border-yeikar-primary'
                              : 'bg-white text-yeikar-neutral/60 border-yeikar-secondary-light/15 hover:border-yeikar-primary/40'
                          }`}
                        >
                          {etiqueta}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="submit"
                    disabled={savingEditCrudo}
                    className="w-full py-2.5 bg-yeikar-secondary hover:bg-yeikar-secondary-light text-white rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50"
                  >
                    {savingEditCrudo ? 'Guardando...' : 'Guardar Cambios'}
                  </button>
                </form>
              )}

              {/* ── TAB: Historial (kardex) ── */}
              {detalleTabCrudo === 'historial' && (
              <div>
                <span className="text-xs font-headline font-black uppercase tracking-wider text-yeikar-secondary">Historial</span>
                {loadingKardexCrudo ? (
                  <div className="flex flex-col items-center justify-center py-8 space-y-3">
                    <div className="w-8 h-8 border-4 border-yeikar-primary border-t-transparent rounded-full animate-spin"></div>
                    <p className="text-xs text-yeikar-neutral/50 font-mono">Cargando historial...</p>
                  </div>
                ) : (
                  <div className="mt-3 space-y-3">
                    {kardexCrudo.length === 0 ? (
                      <p className="text-xs text-yeikar-neutral/40 italic text-center py-4">No se registran movimientos para este ítem.</p>
                    ) : (
                      kardexCrudo.map((mov) => {
                        const isEntry = mov.tipo === 'ENTRADA' || mov.tipo === 'DEVOLUCION';
                        const isAdjustment = mov.tipo === 'AJUSTE';
                        return (
                          <div key={mov.id} className="bg-yeikar-tertiary/10 border border-yeikar-secondary-light/5 rounded-xl p-3 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className={`font-bold uppercase tracking-wider text-[10px] px-2 py-0.5 rounded border ${
                                isAdjustment ? 'bg-slate-50 text-slate-700 border-slate-200' : isEntry ? 'bg-green-50 text-green-700 border-green-200' : 'bg-red-50 text-red-700 border-red-200'
                              }`}>
                                {mov.tipo}
                              </span>
                              <span className="font-mono text-[10px] text-yeikar-neutral/40">
                                {mov.fecha ? new Date(mov.fecha).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}
                              </span>
                            </div>
                            <div className="flex items-baseline justify-between mt-1.5">
                              <span className="text-yeikar-neutral/60 font-medium">Cantidad:</span>
                              <span className={`font-mono font-bold text-sm ${isEntry ? 'text-green-600' : 'text-yeikar-secondary'}`}>
                                {isEntry ? '+' : isAdjustment ? '' : '-'}{parseFloat(String(mov.cantidad)).toLocaleString('es-ES')}
                              </span>
                            </div>
                            {mov.referencia_tipo && (
                              <p className="text-[11px] text-yeikar-neutral/50 mt-0.5">
                                {mov.referencia_tipo === 'PRODUCCION' ? <>Producción de crudo <span className="font-semibold text-yeikar-secondary">#{mov.referencia_id}</span></> : <>Asignado al pedido <span className="font-semibold text-yeikar-secondary">(detalle #{mov.referencia_id})</span></>}
                              </p>
                            )}
                            {mov.creador_nombre && (
                              <p className="text-[10px] text-yeikar-neutral/40 mt-0.5">Registrado por {mov.creador_nombre}</p>
                            )}
                            {mov.observaciones && (
                              <p className="text-[11px] text-yeikar-neutral/50 italic mt-1 bg-white/40 p-1.5 rounded border border-yeikar-secondary-light/5">
                                {mov.observaciones}
                              </p>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
              )}
            </div>
            </motion.div>
          </div>
          );
        })()}
      </div>
        </>
      )}

      {/* Modal para Crear Material/Insumo */}
      {showMaterialModal && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Nuevo Insumo</h3>
              <p className="text-xs text-white/70">Registra un material en el inventario</p>
            </div>
            <form onSubmit={handleCreateMaterial} className="p-6 space-y-4 font-body">
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Nombre del Material *</label>
                <input type="text" required placeholder="Ej. MADERA APAMATE, TELA, etc." value={newMaterial.nombre} onChange={(e) => setNewMaterial(prev => ({ ...prev, nombre: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary uppercase" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Precio Unitario <span className="text-yeikar-neutral/40 font-normal">(Opcional)</span></label>
                  <MontoInput min="0" placeholder="0.00" value={newMaterial.costo_base} onChange={(v) => setNewMaterial(prev => ({ ...prev, costo_base: v }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Stock Mínimo <span className="text-yeikar-neutral/40 font-normal">(Alerta)</span></label>
                  <input type="number" min="0" step="0.5" value={newMaterial.stock_minimo} onChange={(e) => setNewMaterial(prev => ({ ...prev, stock_minimo: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Unidad de Medida *</label>
                <SearchSelect
                  value={newMaterial.unidad_medida_id}
                  onChange={(v) => setNewMaterial(prev => ({ ...prev, unidad_medida_id: String(v) }))}
                  options={unidades.map((u) => ({ value: u.id, label: `${u.nombre} (${u.abreviatura})` }))}
                  placeholder="Seleccionar..."
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Categoría de Inventario <span className="text-yeikar-neutral/40 font-normal">(desglose en la UI)</span></label>
                <SearchSelect
                  value={newMaterial.categoria_inventario_id}
                  onChange={(v) => setNewMaterial(prev => ({ ...prev, categoria_inventario_id: String(v) }))}
                  options={categoriasMaterial.map((c) => ({ value: c.id, label: c.nombre }))}
                  placeholder="Sin categoría..."
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Departamento <span className="text-yeikar-neutral/40 font-normal">(del taller)</span></label>
                <SearchSelect
                  value={newMaterial.departamento ?? ''}
                  onChange={(v) => setNewMaterial(prev => ({ ...prev, departamento: v ? String(v) : null }))}
                  options={[
                    { value: '', label: 'General (sin departamento)' },
                    ...DEPARTAMENTOS.map((d) => ({ value: d.valor, label: d.label })),
                  ]}
                  placeholder="General..."
                />
              </div>
              <div className="rounded-xl border border-yeikar-secondary-light/10 bg-yeikar-tertiary/10 p-3 space-y-3">
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newMaterialEsLamina}
                    onChange={(e) => {
                      const activa = e.target.checked;
                      setNewMaterialEsLamina(activa);
                      if (!activa) {
                        setNewMaterial(prev => ({ ...prev, largo_cm: '', ancho_cm: '' }));
                      }
                    }}
                    className="mt-0.5 h-4 w-4 accent-yeikar-primary"
                  />
                  <span>
                    <span className="block text-xs font-bold text-yeikar-secondary">Es una lámina (MDF, melamina, espuma…)</span>
                    <span className="block text-[11px] text-yeikar-neutral/50">
                      Actívalo solo si quieres consumirla por cortes con costo proporcional al área.
                    </span>
                  </span>
                </label>
                {newMaterialEsLamina && (
                  <>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-yeikar-secondary mb-1">Largo de Lámina (cm)</label>
                        <input type="number" min="0" step="0.01" placeholder="Ej. 244" value={newMaterial.largo_cm} onChange={(e) => setNewMaterial(prev => ({ ...prev, largo_cm: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-yeikar-secondary mb-1">Ancho de Lámina (cm)</label>
                        <input type="number" min="0" step="0.01" placeholder="Ej. 183" value={newMaterial.ancho_cm} onChange={(e) => setNewMaterial(prev => ({ ...prev, ancho_cm: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                      </div>
                    </div>
                    <p className="text-[11px] text-yeikar-neutral/50">
                      Llena <b>largo × ancho</b> para habilitar pedidos por lámina completa y cortes en producción.
                    </p>
                  </>
                )}
              </div>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setShowMaterialModal(false)} disabled={savingMaterial} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50">Cancelar</button>
                <button type="submit" disabled={savingMaterial} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed">{savingMaterial ? 'Creando...' : 'Crear Insumo'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal para Crear Producto de Reventa */}
      {showProductoModal && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">
                {tab === 'plasticos' ? 'Nuevo Producto de Plástico' : 'Nuevo Producto de Reventa'}
              </h3>
              <p className="text-xs text-white/70">
                {tab === 'plasticos'
                  ? 'Producto de plástico que se compra y revende (código clave para promociones).'
                  : 'Producto que se compra y revende (colchón, nevera, electrodoméstico...)'}
              </p>
            </div>
            <form onSubmit={handleCreateProducto} className="p-6 space-y-4 font-body">
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Nombre del Producto *</label>
                <input type="text" required placeholder={tab === 'plasticos' ? 'Ej. CESTA ROPA REDONDA GALAXY, PIPOTE 120 LTS...' : 'Ej. COLCHON QUEEN, NEVERA 12 PIES...'} value={newProducto.nombre} onChange={(e) => setNewProducto(prev => ({ ...prev, nombre: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary uppercase" />
              </div>
              {tab === 'plasticos' && (
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Línea *</label>
                  <select
                    required
                    value={newProducto.linea}
                    onChange={(e) => setNewProducto(prev => ({ ...prev, linea: e.target.value }))}
                    className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary"
                  >
                    <option value="">Selecciona línea...</option>
                    {categoriasPlasticosHoja.map((c) => (
                      <option key={c.id} value={c.id}>{c.nombre.replace(/^PLÁSTICOS\s*/i, '')}</option>
                    ))}
                  </select>
                </div>
              )}
              {tab !== 'plasticos' && (
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                    Categoría <span className="text-yeikar-neutral/40 font-normal">(para el desglose del cierre)</span>
                  </label>
                  <select
                    value={newProducto.categoria_id}
                    onChange={(e) => setNewProducto(prev => ({ ...prev, categoria_id: e.target.value }))}
                    className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary"
                  >
                    <option value="">Sin categoría (saldrá aparte en el cierre)</option>
                    {categoriasReventaHoja.map((c) => (
                      <option key={c.id} value={c.id}>{etiquetaCategoria(c, categoriasProducto)}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Código <span className="text-yeikar-neutral/40 font-normal">(Opcional)</span></label>
                  <input type="text" placeholder="Ej. 042-3794-4" value={newProducto.codigo} onChange={(e) => setNewProducto(prev => ({ ...prev, codigo: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Cantidad inicial <span className="text-yeikar-neutral/40 font-normal">(0 = sin stock)</span></label>
                  <input type="number" min="0" step="1" placeholder="0" value={newProducto.cantidad_inicial} onChange={(e) => setNewProducto(prev => ({ ...prev, cantidad_inicial: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                  Fecha de la entrada <span className="text-yeikar-neutral/40 font-normal">(por defecto hoy · cámbiala si la compra fue otro día)</span>
                </label>
                <input type="date" max={hoyVE()} value={newProducto.fecha} onChange={(e) => setNewProducto(prev => ({ ...prev, fecha: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                {newProducto.fecha && newProducto.fecha !== hoyVE() && (
                  <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1">
                    La entrada inicial quedará con fecha anterior.
                  </p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Stock Mínimo <span className="text-yeikar-neutral/40 font-normal">(Alerta)</span></label>
                  <input type="number" min="0" step="0.5" value={newProducto.stock_minimo} onChange={(e) => setNewProducto(prev => ({ ...prev, stock_minimo: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Moneda de los Precios *</label>
                  <SearchSelect
                    value={newProducto.moneda_id}
                    onChange={(v) => setNewProducto(prev => ({ ...prev, moneda_id: String(v) }))}
                    options={monedas.map((m) => ({ value: m.id, label: `${m.codigo} (${m.simbolo})` }))}
                    placeholder="Seleccionar..."
                  />
                </div>
              </div>
              <p className="text-[10px] text-yeikar-neutral/40 -mt-2">
                La cantidad entra al inventario al crear el producto (después puedes sumar o restar con movimientos). La moneda es en la que compraste (USD para importados).
              </p>
              {/* Precios: opcionales, se pueden completar después desde el detalle */}
              <div className="bg-yeikar-tertiary/15 border border-yeikar-secondary-light/10 rounded-2xl p-4 space-y-3">
                <p className="text-[11px] font-headline font-black uppercase tracking-wider text-yeikar-secondary">
                  Precios <span className="text-yeikar-neutral/40 font-normal normal-case tracking-normal">(opcional — los puedes completar después desde el producto)</span>
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                      Costo de Compra (Lista) <span className="text-yeikar-neutral/40 font-normal">(Opcional)</span>
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-yeikar-neutral/40">{simboloPrecio}</span>
                      <MontoInput
                        min="0"
                        placeholder="0.00"
                        value={newProducto.costo_base}
                        onChange={(v) => setNewProducto(prev => ({ ...prev, costo_base: v }))}
                        className="w-full pl-8 pr-3 py-2.5 bg-white border border-yeikar-secondary-light/15 rounded-xl text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                      % Descuento <span className="text-yeikar-neutral/40 font-normal">(combinado)</span>
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        placeholder="Ej: 36.95"
                        value={newProducto.descuento_porcentaje}
                        onChange={(e) => setNewProducto(prev => ({ ...prev, descuento_porcentaje: e.target.value }))}
                        className="w-full pr-8 pl-3 py-2.5 bg-white border border-yeikar-secondary-light/15 rounded-xl text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-yeikar-neutral/40">%</span>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                    Precio de Venta <span className="text-yeikar-neutral/40 font-normal">(Opcional)</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-yeikar-neutral/40">{simboloPrecio}</span>
                    <MontoInput
                      min="0"
                      placeholder="0.00"
                      value={newProducto.precio_venta}
                      onChange={(v) => setNewProducto(prev => ({ ...prev, precio_venta: v }))}
                      className="w-full pl-8 pr-3 py-2.5 bg-white border border-yeikar-secondary-light/15 rounded-xl text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono"
                    />
                  </div>
                  <p className="text-[10px] text-yeikar-neutral/40 mt-1">
                    Precio al público en la misma moneda. También puedes fijarlo después desde Productos.
                  </p>
                </div>

                {/* Desglose de Descuento si aplica */}
                {parseFloat(newProducto.costo_base || '0') > 0 && parseFloat(newProducto.descuento_porcentaje || '0') > 0 && (() => {
                  const bruto = parseFloat(newProducto.costo_base || '0') || 0;
                  const desc = parseFloat(newProducto.descuento_porcentaje || '0') || 0;
                  const montoDesc = (bruto * desc) / 100;
                  const neto = Math.max(0, bruto - montoDesc);
                  return (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 text-xs space-y-1 text-emerald-900">
                      <div className="flex justify-between">
                        <span className="text-emerald-700">Precio lista de compra:</span>
                        <span className="font-mono">{simboloPrecio}{fmtNumero(bruto, 2)}</span>
                      </div>
                      <div className="flex justify-between text-emerald-700 font-semibold">
                        <span>Descuento aplicado ({desc}%):</span>
                        <span className="font-mono">-{simboloPrecio}{fmtNumero(montoDesc, 2)}</span>
                      </div>
                      <div className="flex justify-between font-bold border-t border-emerald-200 pt-1 text-emerald-950">
                        <span>Costo neto real de inventario:</span>
                        <span className="font-mono">{simboloPrecio}{fmtNumero(neto, 2)}</span>
                      </div>
                    </div>
                  );
                })()}

                {/* Ganancia en vivo vs. precio de venta */}
                {(() => {
                  const bruto = parseFloat(newProducto.costo_base || '0') || 0;
                  const desc = parseFloat(newProducto.descuento_porcentaje || '0') || 0;
                  const neto = desc > 0 ? Math.max(0, bruto * (1 - desc / 100)) : bruto;
                  const venta = parseFloat(newProducto.precio_venta || '0') || 0;
                  const cant = parseFloat(newProducto.cantidad_inicial || '0') || 0;
                  if (neto <= 0) return null;
                  if (venta <= 0) {
                    return (
                      <p className="text-[10px] text-yeikar-neutral/50 bg-white border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                        Con costo neto de {simboloPrecio}{fmtNumero(neto, 2)}, un <b>60% de ganancia</b> daría un precio de venta de ≈ {simboloPrecio}{fmtNumero(neto * 1.6, 2)}.
                      </p>
                    );
                  }
                  const ganancia = venta - neto;
                  const pct = (ganancia / neto) * 100;
                  return (
                    <div className={`rounded-xl p-2.5 text-xs space-y-1 border ${ganancia >= 0 ? 'bg-teal-50 border-teal-200 text-teal-900' : 'bg-red-50 border-red-200 text-red-900'}`}>
                      <div className="flex justify-between font-bold">
                        <span>Ganancia por unidad:</span>
                        <span className="font-mono">{simboloPrecio}{fmtNumero(ganancia, 2)} ({pct.toFixed(1)}%)</span>
                      </div>
                      {cant > 0 && (
                        <div className="flex justify-between text-[11px]">
                          <span>Total de la compra ({cant} × neto):</span>
                          <span className="font-mono">{simboloPrecio}{fmtNumero(neto * cant, 2)}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Foto de referencia (opcional) */}
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Foto de Referencia <span className="text-yeikar-neutral/40 font-normal">(Opcional)</span></label>
                <div className="flex items-center gap-3">
                  {fotoProductoPreview && (
                    <img src={fotoProductoPreview} alt="Vista previa de la foto de referencia" className="h-16 w-16 rounded-xl object-cover border border-yeikar-primary/40" />
                  )}
                  <label className={`flex items-center justify-center gap-1.5 h-16 flex-1 px-3 rounded-xl border-2 border-dashed border-yeikar-secondary-light/20 hover:border-yeikar-primary/50 cursor-pointer text-[11px] font-bold text-yeikar-neutral/50 transition-colors ${fotoProductoPreview ? '' : 'border-solid bg-yeikar-tertiary/20'}`}>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                    {fotoProducto ? 'Cambiar foto' : 'Subir foto'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/heic"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setFotoProducto(f);
                        if (fotoProductoPreview) URL.revokeObjectURL(fotoProductoPreview);
                        setFotoProductoPreview(URL.createObjectURL(f));
                      }}
                    />
                  </label>
                </div>
                <p className="text-[10px] text-yeikar-neutral/40 mt-1.5">
                  La imagen se optimiza al subirla (máx. 15 MB; se redimensiona y comprime para no ocupar espacio).
                </p>
              </div>
              {parseFloat(newProducto.cantidad_inicial || '0') > 0 && (() => {
                const refMid = Number(newProducto.moneda_id || MONEDA_BASE_ID);
                const { cuentaId, monedaId } = parsePagoKey(newProducto.cuenta_pago_id);
                const pagoMid = monedaId ?? refMid;
                const pagoCod = codMonedaDe(pagoMid);
                const refCod = codMonedaDe(refMid);
                const necesitaTasa = !!cuentaId && pagoMid !== refMid;
                const par = resolverParMonedas(refCod, pagoCod);
                const tasaNum = parseFloat(newProducto.tasa_pago || '0') || 0;
                const bruto = parseFloat(newProducto.costo_base || '0') || 0;
                const desc = parseFloat(newProducto.descuento_porcentaje || '0') || 0;
                const neto = desc > 0 ? Math.max(0, bruto * (1 - desc / 100)) : bruto;
                const cant = parseFloat(newProducto.cantidad_inicial || '0') || 0;
                const totalRef = neto * cant;
                const puedeFiar = neto > 0;
                const fiado = !cuentaId;
                const deduc = !cuentaId ? 0
                  : pagoMid === refMid ? totalRef
                  : convertirMonedaHumana(totalRef, refCod, pagoCod, tasaNum);
                return (
                  <div className="space-y-2 rounded-2xl border border-yeikar-secondary-light/10 bg-yeikar-tertiary/15 p-4">
                    <div>
                      <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                        ¿Se pagó esta entrada? *
                      </label>
                      <SearchSelect
                        value={newProducto.cuenta_pago_id}
                        onChange={(v) => setNewProducto(prev => ({ ...prev, cuenta_pago_id: String(v), tasa_pago: '' }))}
                        options={[
                          { value: '', label: 'No se pagó — quedó fiada al proveedor' },
                          ...cuentasPago.map((c) => ({ value: c.key, label: `${c.nombre} · ${c.codigo}` })),
                        ]}
                        placeholder="Elige la cuenta si se pagó..."
                      />
                      <p className="text-[10px] text-yeikar-neutral/40 mt-1">
                        Si eliges una cuenta, se registra la salida de caja de la compra. Si no, la deuda queda en <b>Por Pagar</b>.
                      </p>
                    </div>
                    {fiado && (
                      <div>
                        <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                          Proveedor {puedeFiar && <span className="text-red-500">*</span>}
                        </label>
                        <input
                          type="text"
                          value={newProducto.proveedor_nombre}
                          onChange={(e) => setNewProducto(prev => ({ ...prev, proveedor_nombre: e.target.value }))}
                          placeholder="¿A quién le quedó fiado?"
                          className="w-full bg-white border border-yeikar-secondary-light/15 rounded-xl px-3 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary"
                        />
                        {puedeFiar ? (
                          <p className="text-[11px] text-red-600/80 bg-red-50/70 border border-red-100 rounded-lg px-3 py-2 mt-1.5">
                            Se registrará una deuda de ≈ <b>{simboloPrecio}{fmtNumero(totalRef, 2)}</b> ({cant.toLocaleString('es-CO')} × {simboloPrecio}{fmtNumero(neto, 2)}) en <b>Egresos y Gastos → Por Pagar</b>.
                          </p>
                        ) : (
                          <p className="text-[11px] text-yeikar-neutral/60 bg-white/70 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2 mt-1.5">
                            Sin costo unitario no hay deuda que registrar: la entrada solo suma stock.
                          </p>
                        )}
                      </div>
                    )}
                    {cuentaId && necesitaTasa && (
                      <div>
                        <label className="block text-xs font-bold text-yeikar-secondary mb-1">
                          Tasa de cambio * <span className="text-yeikar-neutral/40 font-normal">({par.label})</span>
                        </label>
                        <input
                          type="number" step="any" min="0" required
                          value={newProducto.tasa_pago}
                          onChange={(e) => setNewProducto(prev => ({ ...prev, tasa_pago: e.target.value }))}
                          placeholder={`Ej: ${par.placeholder}`}
                          className="w-full bg-white border border-yeikar-secondary-light/15 rounded-xl p-2.5 text-sm font-mono text-yeikar-neutral focus:outline-none focus:border-yeikar-primary"
                        />
                      </div>
                    )}
                    {!!cuentaId && (
                      <p className="text-[11px] text-yeikar-neutral/70 bg-emerald-50/70 border border-emerald-100 rounded-lg px-3 py-2">
                        Se descontarán ≈ <b>{deduc.toLocaleString('es-CO', { maximumFractionDigits: 2 })} {pagoCod}</b> desde <b>{cuentasPago.find((c) => c.key === newProducto.cuenta_pago_id)?.nombre}</b>
                        {necesitaTasa && tasaNum <= 0 ? ' · falta la tasa' : ''}
                      </p>
                    )}
                  </div>
                );
              })()}
              {parseFloat(newProducto.cantidad_inicial || '0') > 0 ? (
                <p className="text-[11px] text-yeikar-neutral/50 italic bg-yeikar-tertiary/30 border border-yeikar-secondary-light/5 rounded-lg px-3 py-2">
                  Se registrará una entrada inicial de {newProducto.cantidad_inicial} unidad(es) en {ubicaciones[0]?.nombre || 'Depósito Principal'}{parseFloat(newProducto.costo_base || '0') > 0 ? ` con ese costo (${simboloPrecio}${fmtNumero(parseFloat(newProducto.costo_base), 2)} c/u)` : ''}.
                </p>
              ) : (
                <p className="text-[11px] text-yeikar-neutral/50 italic bg-yeikar-tertiary/30 border border-yeikar-secondary-light/5 rounded-lg px-3 py-2">
                  El producto se crea en <b>stock 0</b>. Después puedes registrar una entrada desde su detalle.
                </p>
              )}
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setShowProductoModal(false)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={savingProducto} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{savingProducto ? 'Creando...' : 'Crear Producto'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal para Alta de Ítem en Crudo */}
      {showCrudoModal && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Nuevo Ítem en Crudo</h3>
              <p className="text-xs text-white/70">Ítem libre de inventario intermedio (generalmente ebanistería).</p>
            </div>
            <form onSubmit={handleCreateCrudo} className="p-6 space-y-4 font-body">
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Nombre *</label>
                <input
                  type="text" required maxLength={200}
                  placeholder="Ej: Marco de cama en nogal"
                  value={newCrudo.nombre}
                  onChange={(e) => setNewCrudo(prev => ({ ...prev, nombre: e.target.value }))}
                  className={inputCls.replace('font-mono', '').replace(' uppercase', '')}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Stock inicial</label>
                  <input
                    type="number" min="0" step="any"
                    placeholder="0 = por producir"
                    value={newCrudo.cantidad}
                    onChange={(e) => setNewCrudo(prev => ({ ...prev, cantidad: e.target.value }))}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Costo c/u (COP)</label>
                  <MontoInput
                    min="0"
                    placeholder="Opcional"
                    value={newCrudo.costo}
                    onChange={(v) => setNewCrudo(prev => ({ ...prev, costo: v }))}
                    className={inputCls}
                  />
                </div>
              </div>
              <p className="text-[11px] text-yeikar-neutral/50 italic bg-yeikar-tertiary/30 border border-yeikar-secondary-light/5 rounded-lg px-3 py-2">
                Lo ya hecho entra con stock + costo (base del futuro egreso) sin descontar materiales. En 0 queda listo para producir en Producción de Crudos.
              </p>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Foto de referencia <span className="text-yeikar-neutral/40 font-normal">(opcional · se comprime sola)</span></label>
                <div className="flex items-center gap-3">
                  {fotoCrudoPreview ? (
                    <img src={fotoCrudoPreview} alt="Vista previa" className="w-24 h-24 rounded-lg object-cover border border-yeikar-secondary-light/15" />
                  ) : (
                    <span className="w-16 h-16 rounded-lg bg-yeikar-tertiary flex items-center justify-center text-yeikar-secondary/40 text-[10px] font-bold">SIN FOTO</span>
                  )}
                  <div className="flex flex-col gap-2 flex-1">
                    <button
                      type="button"
                      onClick={() => fotoCrudoCameraRef.current?.click()}
                      className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h2l1-2h8l1 2h2a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><circle cx="12" cy="13" r="3" /></svg>
                      Tomar foto
                    </button>
                    <button
                      type="button"
                      onClick={() => fotoCrudoGalleryRef.current?.click()}
                      className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                      Desde galería
                    </button>
                  </div>
                  <input ref={fotoCrudoCameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleFotoCrudo} />
                  <input ref={fotoCrudoGalleryRef} type="file" accept="image/*" className="hidden" onChange={handleFotoCrudo} />
                </div>
                {fotoCrudo && (
                  <button type="button" onClick={quitarFotoCrudo} className="mt-1.5 text-[10px] font-bold text-red-600 hover:underline">
                    Quitar foto
                  </button>
                )}
              </div>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setShowCrudoModal(false)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={savingCrudo} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{savingCrudo ? 'Guardando...' : 'Guardar Ítem'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal para Asignar Crudo a un Detalle de Pedido */}
      {asignarCrudoTarget && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Asignar a Pedido</h3>
              <p className="text-xs text-white/70">
                {asignarCrudoTarget.nombre} · Stock: {asignarCrudoTarget.cantidad.toLocaleString('es-ES')}
              </p>
            </div>
            <form onSubmit={handleAsignarCrudo} className="p-6 space-y-4 font-body">
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">ID del Detalle de Pedido *</label>
                <input
                  type="number" min="1" required
                  placeholder="Ej: 123"
                  value={detallePedidoInput}
                  onChange={(e) => setDetallePedidoInput(e.target.value)}
                  className={inputCls}
                />
                <p className="text-[11px] text-yeikar-neutral/50 mt-1">
                  Se descuenta 1 pieza del stock del ítem. No auto-marca etapas: el supervisor cierra las áreas manualmente en el flujo normal de producción.
                </p>
              </div>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setAsignarCrudoTarget(null)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={asignando} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{asignando ? 'Asignando...' : 'Asignar'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Nueva Pieza de Exhibición */}
      {showPiezaModal && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Nueva Pieza de Exhibición</h3>
              <p className="text-xs text-white/70">Nombre, precio de venta y costo de producción. Pieza única: sin entradas de inventario — se vende por el cotizador y al venderse se da de baja sola.</p>
            </div>
            <form onSubmit={handleCreatePieza} className="p-6 space-y-4 font-body">
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Nombre de la pieza *</label>
                <input type="text" required placeholder="Ej. CAMA MODELO ORBE MUESTRARIO" value={newPieza.nombre} onChange={(e) => setNewPieza(prev => ({ ...prev, nombre: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary uppercase" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Precio venta (USD) *</label>
                  <MontoInput min="0" required placeholder="Ej. 1500" value={newPieza.precio_usd} onChange={(v) => setNewPieza(prev => ({ ...prev, precio_usd: v }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Costo de producir (USD) *</label>
                  <MontoInput min="0" required placeholder="Ej. 900" value={newPieza.costo_usd} onChange={(v) => setNewPieza(prev => ({ ...prev, costo_usd: v }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
              </div>
              {parseFloat(newPieza.precio_usd || '0') > 0 && parseFloat(newPieza.costo_usd || '0') > 0 && (() => {
                const p = parseFloat(newPieza.precio_usd);
                const c = parseFloat(newPieza.costo_usd);
                const g = p - c;
                const pct = c > 0 ? (g / c) * 100 : 0;
                return (
                  <p className={`text-[11px] font-mono rounded-lg px-3 py-1.5 ${g >= 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-600 border border-red-200'}`}>
                    Ganancia: ${g.toLocaleString('es-CO')} ({pct.toFixed(1)}% sobre el costo)
                    {g < 0 && ' · se vende por debajo del costo'}
                  </p>
                );
              })()}
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Cantidad</label>
                <p className="text-xs text-yeikar-neutral/50 bg-yeikar-tertiary/30 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5">
                  Pieza única: entra sin stock y sale con la venta. Si la vas a fabricar, usa "Orden de Producción" en su detalle.
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Foto de la pieza <span className="text-yeikar-neutral/40 font-normal">(opcional · se comprime sola)</span></label>
                <div className="flex items-center gap-3">
                  {fotoPiezaPreview ? (
                    <img src={fotoPiezaPreview} alt="Vista previa" className="w-24 h-24 rounded-lg object-cover border border-yeikar-secondary-light/15" />
                  ) : (
                    <span className="w-16 h-16 rounded-lg bg-yeikar-tertiary flex items-center justify-center text-yeikar-secondary/40 text-[10px] font-bold">SIN FOTO</span>
                  )}
                  <div className="flex flex-col gap-2 flex-1">
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h2l1-2h8l1 2h2a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><circle cx="12" cy="13" r="3" /></svg>
                      Tomar foto
                    </button>
                    <button
                      type="button"
                      onClick={() => galleryInputRef.current?.click()}
                      className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                      Desde galería
                    </button>
                  </div>
                  <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleFotoPieza} />
                  <input ref={galleryInputRef} type="file" accept="image/*" className="hidden" onChange={handleFotoPieza} />
                </div>
                {fotoPieza && (
                  <button type="button" onClick={quitarFotoPieza} className="mt-1.5 text-[10px] font-bold text-red-600 hover:underline">
                    Quitar foto
                  </button>
                )}
              </div>
              <p className="text-[11px] text-yeikar-neutral/50">
                Se registrará como pieza única (sin entradas de inventario). El precio es el de venta (lo sugiere el cotizador) y el costo es lo que costó producirla — así la utilidad de la venta refleja lo que dejó el mueble.
              </p>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setShowPiezaModal(false)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={savingPieza} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{savingPieza ? 'Registrando...' : 'Registrar'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Editar Pieza de Exhibición (nombre/precios/foto — SIN stock) */}
      {editarPieza && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10 max-h-[92vh] flex flex-col overflow-y-auto">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Editar Pieza</h3>
              <p className="text-xs text-white/70">Nombre, precio y costo en dólares, y la foto. El stock no se toca aquí.</p>
            </div>
            <form onSubmit={handleEditarPieza} className="p-6 space-y-4 font-body">
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Nombre de la pieza *</label>
                <input type="text" required value={epForm.nombre} onChange={(e) => setEpForm(prev => ({ ...prev, nombre: e.target.value }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary uppercase" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Precio venta (USD) *</label>
                  <MontoInput min="0" required placeholder="Ej. 1500" value={epForm.precio_usd} onChange={(v) => setEpForm(prev => ({ ...prev, precio_usd: v }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-yeikar-secondary mb-1">Costo de producir (USD)</label>
                  <MontoInput min="0" placeholder="Ej. 900" value={epForm.costo_usd} onChange={(v) => setEpForm(prev => ({ ...prev, costo_usd: v }))} className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-4 py-2.5 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary font-mono" />
                </div>
              </div>
              {parseFloat(epForm.precio_usd || '0') > 0 && parseFloat(epForm.costo_usd || '0') > 0 && (() => {
                const p = parseFloat(epForm.precio_usd);
                const c = parseFloat(epForm.costo_usd);
                const g = p - c;
                const pct = c > 0 ? (g / c) * 100 : 0;
                return (
                  <p className={`text-[11px] font-mono rounded-lg px-3 py-1.5 ${g >= 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-600 border border-red-200'}`}>
                    Ganancia: ${g.toLocaleString('es-CO')} ({pct.toFixed(1)}% sobre el costo)
                    {g < 0 && ' · se vende por debajo del costo'}
                  </p>
                );
              })()}
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">Foto de la pieza <span className="text-yeikar-neutral/40 font-normal">(se comprime sola)</span></label>
                <div className="flex items-center gap-3">
                  {fotoEpPreview ? (
                    <img src={fotoEpPreview} alt="Vista previa" className="w-24 h-24 rounded-lg object-cover border border-yeikar-secondary-light/15" />
                  ) : editarPieza.fotos && editarPieza.fotos[0]?.id && !quitarFotoEp ? (
                    <div className="relative shrink-0">
                      <AdjuntoImagen adjunto={editarPieza.fotos[0] as AdjuntoInfo} alt={editarPieza.nombre} className="w-24 h-24 rounded-lg object-cover border border-yeikar-secondary-light/15" />
                      <button
                        type="button"
                        onClick={() => setQuitarFotoEp(true)}
                        title="Quitar esta foto"
                        className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-red-500 text-white text-[10px] font-black flex items-center justify-center hover:bg-red-600 transition-colors"
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <span className="w-16 h-16 rounded-lg bg-yeikar-tertiary flex items-center justify-center text-yeikar-secondary/40 text-[10px] font-bold">SIN FOTO</span>
                  )}
                  <div className="flex flex-col gap-2 flex-1">
                    <button
                      type="button"
                      onClick={() => epCameraRef.current?.click()}
                      className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h2l1-2h8l1 2h2a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><circle cx="12" cy="13" r="3" /></svg>
                      Tomar foto
                    </button>
                    <button
                      type="button"
                      onClick={() => epGalleryRef.current?.click()}
                      className="py-2 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                      Desde galería
                    </button>
                  </div>
                  <input ref={epCameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleFotoEp} />
                  <input ref={epGalleryRef} type="file" accept="image/*" className="hidden" onChange={handleFotoEp} />
                </div>
                {(fotoEp || quitarFotoEp) && (
                  <button
                    type="button"
                    onClick={() => { setQuitarFotoEp(false); quitarFotoEpArchivo(); }}
                    className="mt-1.5 text-[10px] font-bold text-red-600 hover:underline"
                  >
                    {fotoEp ? 'Quitar la foto nueva' : 'Dejar la foto como estaba'}
                  </button>
                )}
                {quitarFotoEp && !fotoEp && (
                  <p className="mt-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
                    La foto actual se eliminará al guardar.
                  </p>
                )}
              </div>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setEditarPieza(null)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={savingEp} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{savingEp ? 'Guardando...' : 'Guardar cambios'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Orden de Producción (pieza de exhibición) */}
      {producirPieza && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Orden de Producción</h3>
              <p className="text-xs text-white/70">Fabricar la pieza sin pedido de cliente</p>
            </div>
            <form onSubmit={handleProducirPieza} className="p-6 space-y-4 font-body">
              <div className="bg-yeikar-tertiary/10 border border-yeikar-secondary-light/10 rounded-xl px-4 py-3">
                <p className="text-xs text-yeikar-neutral/50">Se creará una orden de producción para</p>
                <p className="font-headline font-black text-yeikar-secondary text-sm mt-0.5">{producirPieza.nombre}</p>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs text-yeikar-neutral/60">
                  La orden entra al <b>Kanban de Producción</b> como una tarjeta sin cliente (marcada "EXHIBICIÓN"):
                </p>
                <ul className="text-[11px] text-yeikar-neutral/50 list-disc pl-4 space-y-1">
                  <li>Etapas por área (Ebanistería, Tapicería, Pintura...)</li>
                  <li>Consumos de materiales → descuentan inventario de insumos</li>
                  <li>Mano de obra → nómina destajo</li>
                  <li>Al finalizar: costos calculados y la pieza entra sola al showroom con su costo real</li>
                </ul>
              </div>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setProducirPieza(null)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={savingProducir} className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{savingProducir ? 'Creando...' : 'Crear Orden'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Retrabajo (pieza de exhibición ya fabricada) */}
      {retrabajarPieza && (
        <div className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10">
            <div className="bg-gradient-to-r from-amber-500 to-amber-400 text-white px-6 py-5">
              <h3 className="font-headline font-black text-lg">Retrabajo de pieza</h3>
              <p className="text-xs text-white/80">Retocar un mueble del showroom: cambio de color, retapizado, ajustes…</p>
            </div>
            <form onSubmit={handleRetrabajarPieza} className="p-6 space-y-4 font-body">
              <div className="bg-yeikar-tertiary/10 border border-yeikar-secondary-light/10 rounded-xl px-4 py-3">
                <p className="text-xs text-yeikar-neutral/50">Se retrabajará la pieza</p>
                <p className="font-headline font-black text-yeikar-secondary text-sm mt-0.5">{retrabajarPieza.nombre}</p>
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">¿Qué se le va a hacer? (motivo)</label>
                <textarea
                  value={retrabajoForm.motivo}
                  onChange={(e) => setRetrabajoForm((f) => ({ ...f, motivo: e.target.value }))}
                  rows={2}
                  placeholder="Ej. Cambio de color: pintar en nogal oscuro y retapizar"
                  className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-3 py-2 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-yeikar-secondary mb-1">¿Para quién? (opcional)</label>
                <input
                  value={retrabajoForm.cliente}
                  onChange={(e) => setRetrabajoForm((f) => ({ ...f, cliente: e.target.value }))}
                  placeholder="Ej. Sra. Martínez / interesado"
                  className="w-full bg-yeikar-tertiary/20 border border-yeikar-secondary-light/10 rounded-xl px-3 py-2 text-sm text-yeikar-neutral focus:outline-none focus:border-yeikar-primary"
                />
              </div>
              <div className="space-y-1.5">
                <p className="text-xs text-yeikar-neutral/60">
                  Al abrir el retrabajo, la pieza <b>sale del showroom</b> (queda apartada, no se puede vender) y entra al <b>Kanban de Producción</b> como tarjeta "RETRABAJO":
                </p>
                <ul className="text-[11px] text-yeikar-neutral/50 list-disc pl-4 space-y-1">
                  <li>El taller registra los materiales y la mano de obra del retoque (trabajo pagado)</li>
                  <li>Al finalizar, la pieza vuelve al stock con su <b>costo anterior + el costo real del retoque</b></li>
                  <li>No crea stock nuevo; no toca la receta ni el precio del catálogo</li>
                </ul>
              </div>
              <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                <button type="button" onClick={() => setRetrabajarPieza(null)} className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors">Cancelar</button>
                <button type="submit" disabled={savingRetrabajo} className="flex-1 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50">{savingRetrabajo ? 'Abriendo...' : 'Crear Retrabajo'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: corregir una ENTRADA manual (todos los campos del formulario) */}
      {movimientoEditando && formEditarMov && (() => {
        const cuentaPrincipal = parsePagoKey(formEditarMov.pago_key);
        const cantidad = Number(formEditarMov.cantidad || '0') || 0;
        const precioDigitado = Number(formEditarMov.precio_moneda || '0') || 0;
        const tasaPrecio = Number(formEditarMov.tasa_precio || '0') || 0;
        const precioBrutoCop = formEditarMov.moneda_precio_id === MONEDA_BASE_ID
          ? precioDigitado
          : precioDigitado * tasaPrecio;
        const descuentoPct = Number(formEditarMov.descuento_porcentaje || '0') || 0;
        const costoUnitario = Math.round(Math.max(0, precioBrutoCop * (1 - descuentoPct / 100)) * 100) / 100;
        const totalCompra = Math.round(cantidad * costoUnitario * 100) / 100;
        const fleteUnidad = Number(formEditarMov.llevada_unidad || '0') || 0;
        const fleteTotal = Math.round(fleteUnidad * cantidad * 100) / 100;
        const totalConFlete = Math.round((totalCompra + fleteTotal) * 100) / 100;
        const pagoCod = codMonedaDe(cuentaPrincipal.monedaId);
        const tasaPago = Number(formEditarMov.tasa_pago || '0') || 0;
        const necesitaTasa = !!cuentaPrincipal.cuentaId && pagoCod !== 'COP';
        const cuentasEditor = cuentasPago.map((c) => ({
          key: c.key,
          label: c.nombre,
          monedaId: c.monedaId ?? 1,
          codigo: c.codigo,
        }));
        const montoPrincipalNum = Number(formEditarMov.monto_principal || '0') || 0;
        const equivPrincipal = pagoCod === 'COP'
          ? montoPrincipalNum
          : (tasaPago > 0 ? convertirMonedaHumana(montoPrincipalNum, pagoCod, 'COP', tasaPago) : 0);
        const pagoPrincipalAuto = pagoCod === 'COP'
          ? totalConFlete
          : (tasaPago > 0 ? convertirMonedaHumana(totalConFlete, 'COP', pagoCod, tasaPago) : 0);
        const totalCaja = pagosEdicion.length > 0 ? montoPrincipalNum : pagoCod === 'COP'
          ? totalConFlete
          : (tasaPago > 0 ? convertirMonedaHumana(totalConFlete, 'COP', pagoCod, tasaPago) : 0);
        const cuentaPrincipalNombre =
          cuentasPago.find((c) => c.key === formEditarMov.pago_key)?.nombre ?? 'la cuenta principal';
        return (
          <div
            className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
            onClick={cerrarEdicionMovimiento}
          >
            <div
              className="bg-white rounded-3xl shadow-xl max-w-xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-yeikar-secondary-light/10"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-yeikar-secondary to-yeikar-secondary-light text-white px-6 py-5">
                <p className="text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-white/60">
                  Corregir entrada
                </p>
                <h3 className="font-headline font-black text-lg truncate">
                  {materialSeleccionado?.nombre ?? 'Insumo'}
                </h3>
                <p className="text-xs text-white/70 mt-1">
                  Se ajustan stock, gasto, caja y deuda en una sola operación.
                </p>
              </div>
              <form aria-label="Corregir entrada de insumo" onSubmit={guardarEdicionMovimiento} className="p-6 space-y-4 overflow-y-auto font-body">
                {cargandoDetalleMov ? (
                  <div className="flex flex-col items-center justify-center py-10 space-y-3">
                    <div className="w-8 h-8 border-4 border-yeikar-primary border-t-transparent rounded-full animate-spin" />
                    <p className="text-xs text-yeikar-neutral/50 font-mono">Cargando pagos de la entrada...</p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Cantidad</label>
                                <input
                                  aria-label="Cantidad"
                                  type="number"
                                  min="0.0001"
                          step="any"
                          value={formEditarMov.cantidad}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, cantidad: e.target.value } : f)}
                          className={inputCls}
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Precio unitario ({codMonedaDe(formEditarMov.moneda_precio_id)})
                        </label>
                        <div className="flex gap-2">
                          <MontoInput
                            min="0"
                            placeholder="0.00"
                            value={formEditarMov.precio_moneda}
                            onChange={(v) => setFormEditarMov((f) => f ? { ...f, precio_moneda: v } : f)}
                            className={inputCls}
                          />
                          <select
                            value={formEditarMov.moneda_precio_id}
                            onChange={(e) => setFormEditarMov((f) => f ? {
                              ...f,
                              moneda_precio_id: Number(e.target.value) || MONEDA_BASE_ID,
                              precio_moneda: '',
                              tasa_precio: '',
                            } : f)}
                            className="w-24 rounded-lg border border-yeikar-secondary-light/20 bg-white px-2 text-xs font-mono"
                            title="Moneda en la que se digita el precio"
                          >
                            {monedas.filter((m) => m.activo !== false).map((m) => (
                              <option key={m.id} value={m.id}>{m.codigo}</option>
                            ))}
                          </select>
                        </div>
                        {formEditarMov.moneda_precio_id !== MONEDA_BASE_ID && (
                          <div className="space-y-1 pt-1">
                            <label className="text-[10px] font-semibold text-yeikar-neutral/60">
                              Tasa del precio · 1 {codMonedaDe(formEditarMov.moneda_precio_id)} = ? COP
                            </label>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={formEditarMov.tasa_precio}
                              onChange={(e) => setFormEditarMov((f) => f ? { ...f, tasa_precio: e.target.value } : f)}
                              className={inputCls}
                              required={precioDigitado > 0}
                            />
                          </div>
                        )}
                        <p className="text-[10px] text-yeikar-neutral/50">
                          Precio bruto: ${precioBrutoCop.toLocaleString('es-CO', { maximumFractionDigits: 2 })} COP · Neto con descuento: ${costoUnitario.toLocaleString('es-CO', { maximumFractionDigits: 2 })} COP
                        </p>
                        <p className="text-[10px] text-yeikar-neutral/40">
                          El costo histórico se conserva en COP; puedes cambiar la moneda para volver a digitar el precio.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Fecha</label>
                        <input
                          type="date"
                          max={hoyVE()}
                          value={formEditarMov.fecha}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, fecha: e.target.value } : f)}
                          className={inputCls}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Proveedor</label>
                        <input
                          type="text"
                          value={formEditarMov.proveedor_nombre}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, proveedor_nombre: e.target.value } : f)}
                          placeholder="Ej. pintutecnicas"
                          className={inputCls.replace('font-mono', '')}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Cliente <span className="text-yeikar-neutral/40 font-normal">(comprado para)</span>
                        </label>
                        <input
                          type="text"
                          value={formEditarMov.cliente_nombre}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, cliente_nombre: e.target.value } : f)}
                          placeholder="Opcional"
                          className={inputCls.replace('font-mono', '')}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Descuento <span className="text-yeikar-neutral/40 font-normal">(%)</span>
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.1"
                          value={formEditarMov.descuento_porcentaje}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, descuento_porcentaje: e.target.value } : f)}
                          placeholder="0"
                          className={inputCls}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Zona / Departamento</label>
                        <SearchSelect
                          value={formEditarMov.departamento}
                          onChange={(v) => setFormEditarMov((f) => f ? { ...f, departamento: v === '' ? '' : String(v) } : f)}
                          options={[
                            { value: '', label: 'General (sin zona)' },
                            ...DEPARTAMENTOS.map((d) => ({ value: d.valor, label: d.label })),
                          ]}
                          placeholder="General..."
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Quién trajo</label>
                        <input
                          type="text"
                          value={formEditarMov.recibido_por}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, recibido_por: e.target.value } : f)}
                          placeholder="Ej. andres"
                          className={inputCls.replace('font-mono', '')}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          Flete / llevada <span className="text-yeikar-neutral/40 font-normal">(por unidad)</span>
                        </label>
                        <input
                          aria-label="Flete por unidad"
                          type="number"
                          min="0"
                          step="any"
                          value={formEditarMov.llevada_unidad}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, llevada_unidad: e.target.value } : f)}
                          placeholder="0"
                          className={inputCls}
                        />
                        {fleteTotal > 0 && (
                          <p className="text-[10px] text-yeikar-neutral/50">
                            Flete total: <span className="font-mono">${fleteTotal.toLocaleString('es-CO')}</span>
                          </p>
                        )}
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">Observaciones</label>
                        <textarea
                          rows={2}
                          value={formEditarMov.observaciones}
                          onChange={(e) => setFormEditarMov((f) => f ? { ...f, observaciones: e.target.value } : f)}
                          className={inputCls.replace('font-mono', '')}
                        />
                      </div>
                    </div>

                    {/* Pago: misma lógica del formulario de creación. */}
                    <div className="space-y-3 pt-2 border-t border-yeikar-secondary-light/10">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-yeikar-secondary">
                          ¿Se pagó esta entrada? <span className="text-yeikar-neutral/40 font-normal">(si no, queda fiada)</span>
                        </label>
                        <SearchSelect
                          value={formEditarMov.pago_key}
                          onChange={(v) => {
                            const key = String(v);
                            const cuenta = parsePagoKey(key);
                            setFormEditarMov((f) => f ? {
                              ...f,
                              pago_key: key,
                              tasa_pago: cuenta.monedaId === MONEDA_BASE_ID ? '' : f.tasa_pago,
                              monto_principal: '',
                            } : f);
                            if (!cuenta.cuentaId) {
                              setPagosEdicion([]);
                            }
                          }}
                          options={[
                            {
                              value: '',
                              label: totalCompra > 0
                                ? 'No se pagó — quedó fiada al proveedor'
                                : 'Sin pago (solo suma stock)',
                            },
                            ...cuentasPago.map((c) => ({ value: c.key, label: `Sí, desde ${c.nombre} · ${c.codigo}` })),
                          ]}
                          placeholder="Elige la cuenta si se pagó..."
                        />
                      </div>

                      {!cuentaPrincipal.cuentaId && totalCompra > 0 && (
                        <div className="space-y-1.5">
                          <p className="text-[11px] text-red-600/80 bg-red-50/70 border border-red-100 rounded-lg px-3 py-2">
                            Se registrará una deuda de ≈{' '}
                            <b>${totalConFlete.toLocaleString('es-CO')} COP</b> en{' '}
                            <b>Egresos y Gastos → Por Pagar</b>.
                          </p>
                          {!formEditarMov.proveedor_nombre.trim() && (
                            <p className="text-[11px] font-bold text-red-600">
                              Al fiar es obligatorio indicar el proveedor.
                            </p>
                          )}
                        </div>
                      )}

                      {!cuentaPrincipal.cuentaId && totalCompra === 0 && (
                        <p className="text-[11px] text-yeikar-neutral/60 bg-white/70 border border-yeikar-secondary-light/10 rounded-lg px-3 py-2">
                          Sin costo unitario no hay deuda: la entrada solo suma stock.
                        </p>
                      )}

                      {necesitaTasa && (
                        <div className="space-y-1">
                          <label className="text-xs font-bold text-yeikar-secondary">
                            Tasa de cambio <span className="text-yeikar-neutral/40 font-normal">(1 {pagoCod} = ? COP)</span>
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={formEditarMov.tasa_pago}
                            onChange={(e) => setFormEditarMov((f) => f ? { ...f, tasa_pago: e.target.value } : f)}
                            placeholder="Ej. 4000"
                            className={inputCls}
                            required={necesitaTasa}
                          />
                        </div>
                      )}

                      {!!cuentaPrincipal.cuentaId && (
                        <div className="text-[11px] text-emerald-900 bg-emerald-50/70 border border-emerald-100 rounded-lg px-3 py-2">
                          Se descontarán ≈{' '}
                          <b>${totalCaja.toLocaleString('es-CO', { maximumFractionDigits: 2 })} {pagoCod}</b>{' '}
                          desde <b>{cuentaPrincipalNombre}</b>
                          {fleteTotal > 0 && (
                            <span className="text-[10px] text-emerald-700/80">
                              {' '}· compra ${totalCompra.toLocaleString('es-CO')} + flete ${fleteTotal.toLocaleString('es-CO')}
                            </span>
                          )}
                        </div>
                      )}

                      {!!cuentaPrincipal.cuentaId && (
                        <div className="space-y-2">
                          {pagosEdicion.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                setFormEditarMov((f) => f ? {
                                  ...f,
                                  monto_principal: String(pagoPrincipalAuto.toFixed(2)),
                                } : f);
                                setPagosEdicion([{ key: '', monto: '', tasa: '', fecha: '' }]);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50/80 px-3 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-100 transition-colors"
                            >
                              + Se pagó parte con otra cuenta / método
                            </button>
                          ) : (
                            <>
                              <div className="rounded-xl border border-yeikar-secondary-light/15 bg-white/70 p-3 space-y-1">
                                <label className="text-[10px] font-bold text-yeikar-neutral/60 uppercase tracking-wider">
                                  ¿Cuánto sale de {cuentaPrincipalNombre}? ({pagoCod})
                                </label>
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  aria-label={`Monto de la cuenta principal (${pagoCod})`}
                                  value={formEditarMov.monto_principal}
                                  onChange={(e) => setFormEditarMov((f) => f ? { ...f, monto_principal: e.target.value } : f)}
                                  placeholder="0.00"
                                  className={inputCls}
                                />
                                {pagoCod !== 'COP' && (
                                  <p className="text-[10px] font-mono text-yeikar-neutral/50">
                                    ≈ {equivPrincipal.toLocaleString('es-CO', { maximumFractionDigits: 2 })} COP
                                    {tasaPago > 0 ? ` · tasa ${tasaPago.toLocaleString('es-CO')}` : ' · falta la tasa'}
                                  </p>
                                )}
                              </div>
                              <PagosMixtosEditor
                                filas={pagosEdicion}
                                cuentas={cuentasEditor}
                                codigoDestino="COP"
                                totalDestino={totalConFlete}
                                tolerancia={toleranciaPagos([
                                  { key: formEditarMov.pago_key, tasa: formEditarMov.tasa_pago }, ...pagosEdicion,
                                ], cuentasEditor, 'COP')}
                                exigirCuadre
                                equivalentePrincipal={equivPrincipal}
                                onChange={setPagosEdicion}
                              />
                            </>
                          )}
                          {fleteTotal > 0 && (
                            <p className="text-[10px] text-yeikar-neutral/50">
                              El flete/llevada (${fleteTotal.toLocaleString('es-CO')} COP) ya está incluido en el total a cubrir entre las cuentas. No se descontará aparte.
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-bold text-yeikar-secondary">
                        Motivo de la corrección <span className="text-yeikar-neutral/40 font-normal">(opcional)</span>
                      </label>
                      <input
                        type="text"
                        value={formEditarMov.motivo_correccion}
                        onChange={(e) => setFormEditarMov((f) => f ? { ...f, motivo_correccion: e.target.value } : f)}
                        placeholder="Ej. La factura traía otro precio"
                        className={inputCls.replace('font-mono', '')}
                      />
                    </div>

                    <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-[11px] text-amber-900">
                      <p>
                        Compra: <b>${totalCompra.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b>
                        {fleteTotal > 0 && <> · Flete: <b>${fleteTotal.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b></>}
                        {' '}· Total: <b>${totalConFlete.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b>
                      </p>
                      <p className="mt-1">
                        Si cambias cantidad o precio, el stock, el gasto y la caja se ajustan por la diferencia.
                        No se permite dejar stock negativo.
                      </p>
                    </div>

                    <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                      <button
                        type="button"
                        onClick={cerrarEdicionMovimiento}
                        className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={guardandoEdicionMov || cargandoDetalleMov}
                        className="flex-1 py-2.5 bg-yeikar-primary hover:bg-yeikar-primary-dark text-yeikar-neutral rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50"
                      >
                        {guardandoEdicionMov ? 'Guardando...' : 'Guardar corrección'}
                      </button>
                    </div>
                  </>
                )}
              </form>
            </div>
          </div>
        );
      })()}

      {/* Modal: anular una ENTRADA manual */}
      {movimientoAnulando && (() => {
        const cantidad = Number(movimientoAnulando.cantidad) || 0;
        const total = cantidad * (Number(movimientoAnulando.costo_unitario) || 0);
        const flete = Number(movimientoAnulando.llevada) || 0;
        const totalConFlete = total + flete;
        return (
          <div
            className="fixed inset-0 bg-yeikar-secondary/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
            onClick={() => { if (!anulandoMov) setMovimientoAnulando(null); }}
          >
            <div
              className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-yeikar-secondary-light/10"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-red-600 to-red-500 text-white px-6 py-5">
                <p className="text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-white/60">
                  Anular entrada
                </p>
                <h3 className="font-headline font-black text-lg truncate">
                  {materialSeleccionado?.nombre ?? 'Insumo'}
                </h3>
              </div>
              <div className="p-6 space-y-4 font-body">
                <p className="text-sm text-yeikar-neutral/70">
                  Se eliminará la entrada y se revertirán sus efectos:
                </p>
                <ul className="text-xs text-yeikar-neutral/60 list-disc pl-4 space-y-1">
                  <li>Stock: <b>−{cantidad.toLocaleString('es-ES')}</b></li>
                  {movimientoAnulando.fiar ? (
                    <li>Cuenta por pagar: <b>${totalConFlete.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b></li>
                  ) : (
                    <>
                      <li>Gasto: <b>${total.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b></li>
                      <li>Salida de caja: <b>${totalConFlete.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b>{flete > 0 ? ' (compra + flete)' : ''}</li>
                    </>
                  )}
                  {flete > 0 && (
                    <li>Flete/llevada: <b>${flete.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</b></li>
                  )}
                </ul>
                <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-[11px] text-red-800">
                  Esta acción no se puede deshacer. Si el material ya se consumió o vendió, el
                  sistema no permitirá bajar el stock a negativo.
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-bold text-yeikar-secondary">
                    Motivo <span className="text-yeikar-neutral/40 font-normal">(opcional)</span>
                  </label>
                  <textarea
                    rows={2}
                    value={motivoAnulacion}
                    onChange={(e) => setMotivoAnulacion(e.target.value)}
                    placeholder="Ej. Entrada duplicada / precio equivocado"
                    className={inputCls.replace('font-mono', '')}
                  />
                </div>
                <div className="flex gap-3 pt-3 border-t border-yeikar-secondary-light/5">
                  <button
                    type="button"
                    onClick={() => setMovimientoAnulando(null)}
                    disabled={anulandoMov}
                    className="flex-1 py-2.5 bg-yeikar-tertiary hover:bg-yeikar-secondary-light/15 text-yeikar-secondary rounded-xl font-bold font-headline text-sm transition-colors disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={confirmarAnulacionMovimiento}
                    disabled={anulandoMov}
                    className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold font-headline text-sm transition-all disabled:opacity-50"
                  >
                    {anulandoMov ? 'Anulando...' : 'Anular entrada'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      <CompraMultipleModal
        key={entradaCorregir ? `corregir:${entradaCorregir.compra_id}` : 'entrada-nueva'}
        open={showCompraMultiple}
        userId={user?.id ?? null}
        onClose={() => { setShowCompraMultiple(false); setEntradaCorregir(undefined); }}
        onCreated={handleCompraMultipleCreada}
        unidades={unidades}
        monedas={monedas}
        ubicaciones={ubicaciones}
        cuentas={cuentasPago}
        categoriasMaterial={categoriasMaterial}
        categoriasProducto={categoriasProducto}
        tiposProducto={tiposProducto}
        entrada={entradaCorregir}
      />
      {showEntradasRegistradas && (
        <EntradasRegistradas
          onClose={() => setShowEntradasRegistradas(false)}
          onEditar={(entrada) => {
            setShowEntradasRegistradas(false);
            setEntradaCorregir(entrada);
            setShowCompraMultiple(true);
          }}
        />
      )}
    </div>
  );
}
