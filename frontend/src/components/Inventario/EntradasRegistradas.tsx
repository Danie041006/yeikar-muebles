import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Pencil, Trash2, X } from 'lucide-react';
import { inventarioService, type EntradaInventarioDetalle, type EntradaInventarioResumen } from '../../services/inventarioService';
import { extractErrorMessage } from '../../utils/format';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { importeCOP } from './PagosEntradaEditor';

interface Props {
  onClose: () => void;
  onEditar: (entrada: EntradaInventarioDetalle) => void;
}

export default function EntradasRegistradas({ onClose, onEditar }: Props) {
  const { hasModulo } = useAuth();
  const toast = useToast();
  const puedeEliminar = hasModulo('inventario', true);
  const [buscar, setBuscar] = useState('');
  const filtro = useDebouncedValue(buscar, 300);
  const [offset, setOffset] = useState(0);
  const [entradas, setEntradas] = useState<EntradaInventarioResumen[]>([]);
  const [total, setTotal] = useState(0);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);

  const [entradaAEliminar, setEntradaAEliminar] = useState<EntradaInventarioResumen | null>(null);
  const [motivoEliminar, setMotivoEliminar] = useState('');
  const [eliminando, setEliminando] = useState(false);
  const [errorEliminar, setErrorEliminar] = useState<string | null>(null);

  useEffect(() => { setOffset(0); }, [filtro]);
  useEffect(() => {
    const alPresionarEscape = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', alPresionarEscape);
    return () => window.removeEventListener('keydown', alPresionarEscape);
  }, [onClose]);
  useEffect(() => {
    let vigente = true;
    setCargando(true);
    inventarioService.getEntradas(filtro, offset).then((respuesta) => {
      if (vigente) { setEntradas(respuesta.entradas); setTotal(respuesta.total); setError(null); }
    }).catch((fallo: unknown) => {
      if (vigente) setError(extractErrorMessage(fallo, 'No se pudieron consultar las entradas.'));
    }).finally(() => { if (vigente) setCargando(false); });
    return () => { vigente = false; };
  }, [filtro, offset, recarga]);

  const abrirCorreccion = async (id: number) => {
    setError(null);
    setCargando(true);
    try { onEditar(await inventarioService.getEntrada(id)); }
    catch (fallo: unknown) { setError(extractErrorMessage(fallo, 'No se pudo recuperar la entrada.')); }
    finally { setCargando(false); }
  };

  const abrirEliminar = (entrada: EntradaInventarioResumen) => {
    setEntradaAEliminar(entrada);
    setMotivoEliminar('');
    setErrorEliminar(null);
  };

  const cerrarEliminar = () => {
    if (eliminando) return;
    setEntradaAEliminar(null);
    setErrorEliminar(null);
  };

  const confirmarEliminar = async () => {
    if (!entradaAEliminar || eliminando) return;
    if (motivoEliminar.trim().length < 3) {
      setErrorEliminar('Escribe el motivo de la eliminación (mínimo 3 caracteres).');
      return;
    }
    setEliminando(true);
    setErrorEliminar(null);
    try {
      await inventarioService.eliminarEntrada(
        entradaAEliminar.compra_id,
        motivoEliminar.trim(),
        entradaAEliminar.version,
      );
      setEntradaAEliminar(null);
      setRecarga((n) => n + 1);
      toast.success('Entrada eliminada. Se revirtieron stock, caja/gastos y deuda fiada.');
    } catch (fallo: unknown) {
      setErrorEliminar(extractErrorMessage(fallo, 'No se pudo eliminar la entrada.'));
    } finally {
      setEliminando(false);
    }
  };

  return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-yeikar-neutral/60 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="entradas-registradas-titulo">
    <section className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-[#fbf8f0] shadow-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b bg-white p-5">
        <div><h2 id="entradas-registradas-titulo" className="font-headline text-xl font-black text-yeikar-secondary">Entradas registradas</h2><p className="mt-1 text-xs text-yeikar-neutral/60">Corrige errores de captura. Para abonar las deudas, usa Gastos → Por Pagar.</p></div>
        <button type="button" onClick={onClose} aria-label="Cerrar entradas registradas" className="rounded-lg p-2"><X size={20} /></button>
      </header>
      <div className="min-h-0 space-y-3 overflow-y-auto p-5">
        <label className="block text-xs font-bold text-yeikar-secondary">Buscar por proveedor u observaciones
          <input className="mt-1 w-full rounded-xl border bg-white p-3 text-sm font-normal" value={buscar} onChange={(evento) => setBuscar(evento.target.value)} />
        </label>
        {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {cargando && <p role="status" className="text-sm">Consultando entrada…</p>}
        {!cargando && entradas.length === 0 && <p className="p-5 text-center text-sm text-yeikar-neutral/60">No hay entradas para mostrar.</p>}
        {entradas.map((entrada) => <article key={entrada.compra_id} className="space-y-2 rounded-2xl border border-yeikar-secondary/10 bg-white p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-headline font-bold text-yeikar-secondary">{entrada.proveedor_nombre || 'Sin proveedor indicado'}</p>
              <p className="text-xs text-yeikar-neutral/60">{entrada.fecha.slice(0, 10).split('-').reverse().join('/')} · versión {entrada.version}</p>
              {entrada.historica && <p className="mt-1 text-[11px] text-amber-800">Entrada anterior al enlace de pagos: al abrirla se verifica si puede corregirse sin adivinar.</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={cargando || eliminando} onClick={() => void abrirCorreccion(entrada.compra_id)} className="inline-flex items-center gap-2 rounded-xl bg-yeikar-secondary px-3 py-2 text-xs font-bold text-white disabled:opacity-50"><Pencil size={14} /> Corregir entrada</button>
              {puedeEliminar && (
                <button type="button" disabled={cargando || eliminando} onClick={() => abrirEliminar(entrada)} className="inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"><Trash2 size={14} /> Eliminar</button>
              )}
            </div>
          </div>
          <p className="text-sm">{entrada.articulos}</p>
          <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs"><span>Total: {importeCOP(Number(entrada.total_en_moneda_base))}</span><span>Pagado al registrar: {importeCOP(Number(entrada.pagado_en_moneda_base))}</span><strong className="text-yeikar-secondary">Pendiente: {importeCOP(Number(entrada.saldo_actual))}</strong></div>
        </article>)}
      </div>
      <footer className="flex shrink-0 items-center justify-between border-t bg-white px-5 py-3 text-xs">
        <span>{total} entradas</span><div className="flex gap-2"><button type="button" aria-label="Entradas anteriores" disabled={offset === 0 || cargando} onClick={() => setOffset(Math.max(0, offset - 25))} className="rounded-lg border p-2 disabled:opacity-40"><ChevronLeft size={16} /></button><button type="button" aria-label="Más entradas" disabled={offset + 25 >= total || cargando} onClick={() => setOffset(offset + 25)} className="rounded-lg border p-2 disabled:opacity-40"><ChevronRight size={16} /></button></div>
      </footer>
    </section>

    {entradaAEliminar && (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-yeikar-neutral/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="eliminar-entrada-titulo">
        <div className="w-full max-w-md space-y-4 rounded-3xl bg-white p-5 shadow-2xl">
          <div>
            <h3 id="eliminar-entrada-titulo" className="font-headline text-lg font-black text-red-700">Eliminar entrada de inventario</h3>
            <p className="mt-1 text-sm text-yeikar-neutral/70">
              Se eliminará la entrada de <b>{entradaAEliminar.proveedor_nombre || 'sin proveedor'}</b> por{' '}
              <b>{importeCOP(Number(entradaAEliminar.total_en_moneda_base))}</b> y se revertirán el stock,
              los pagos de caja/gastos y la deuda fiada si existe. Esta acción no se puede deshacer.
            </p>
          </div>
          <label className="block text-xs font-bold text-yeikar-secondary">Motivo de la eliminación *
            <textarea
              className="mt-1 min-h-20 w-full rounded-xl border bg-white p-3 text-sm font-normal"
              value={motivoEliminar}
              onChange={(evento) => setMotivoEliminar(evento.target.value)}
              placeholder="Ej. compra registrada por error, duplicada, cancelada con el proveedor..."
              maxLength={500}
              autoFocus
            />
          </label>
          {errorEliminar && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{errorEliminar}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={cerrarEliminar} disabled={eliminando} className="rounded-xl border px-4 py-2 text-sm font-bold disabled:opacity-50">Cancelar</button>
            <button type="button" onClick={() => void confirmarEliminar()} disabled={eliminando} className="rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50">
              {eliminando ? 'Eliminando y revirtiendo…' : 'Sí, eliminar y revertir'}
            </button>
          </div>
        </div>
      </div>
    )}
  </div>;
}
