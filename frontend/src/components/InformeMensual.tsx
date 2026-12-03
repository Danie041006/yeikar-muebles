import { useEffect, useState } from 'react';
import {
  reportesService, type ConceptoReporte, type DevolucionVenta, type InformeMensualResponse,
} from '../services/reportesService';
import { getMonedas, type Moneda } from '../services/gastoService';
import { ventaService, type Venta } from '../services/ventaService';
import { fmtFechaVE, hoyVE } from '../utils/fechas';
import { extractErrorMessage, fmtNumero } from '../utils/format';
import { buildInformePrintHtml } from '../utils/informePrintHtml';
import InformeCierre from './InformeCierre';
import { Button, Input, MontoInput, SearchSelect, Spinner } from './ui';

function mesAnterior(mes: string) {
  const [year, month] = mes.split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

export default function InformeMensual({ mes, onMes }: {
  mes: string; onMes: (mes: string) => void;
}) {
  const [moneda, setMoneda] = useState<string>();
  const [informe, setInforme] = useState<InformeMensualResponse>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const recargar = () => setVersion((n) => n + 1);

  useEffect(() => {
    let activo = true;
    setInforme(undefined);
    setError('');
    reportesService.getInformeMensual(mes)
      .then((datos) => { if (activo) setInforme(datos); })
      .catch((err) => { if (activo) setError(extractErrorMessage(err, 'No se pudo cargar el informe.')); });
    return () => { activo = false; };
  }, [mes, version]);

  const vigente = informe?.mes === mes ? informe : undefined;

  const imprimir = (modo: 'resumido' | 'detallado' = 'resumido') => {
    if (!vigente) return;
    const ventana = window.open('', '_blank');
    if (!ventana) {
      setError('Permite las ventanas emergentes para imprimir el informe.');
      return;
    }
    ventana.document.write(buildInformePrintHtml(vigente, modo));
    ventana.document.close();
    ventana.focus();
    ventana.print();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-yeikar-secondary-light/20 bg-white p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm font-bold text-yeikar-secondary">
            Mes del informe
            <Input className="mt-1 block" type="month" lang="es" value={mes} max={hoyVE().slice(0, 7)}
              onChange={(e) => { if (e.target.value) onMes(e.target.value); }} />
          </label>
          <Button variant="outline" onClick={() => onMes(mesAnterior(mes))}>Mes anterior</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => imprimir('resumido')} disabled={!vigente}
            title="5–7 páginas: totales, cartera por cliente y gastos por clasificación">
            PDF resumido
          </Button>
          <Button variant="outline" onClick={() => imprimir('detallado')} disabled={!vigente}
            title="Incluye ventas, facturas de cartera y gastos uno por uno">
            PDF detallado
          </Button>
        </div>
      </div>
      {error && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-800">
        {error}{!vigente && <Button variant="outline" onClick={recargar}>Reintentar</Button>}
      </div>}
      {vigente ? (
        <>
          <InformeCierre informe={vigente} moneda={moneda} onMoneda={setMoneda} />
          <details className="rounded-2xl border border-yeikar-secondary-light/20 bg-white p-4">
            <summary className="cursor-pointer font-headline font-bold text-yeikar-secondary">Ajustes del informe y devoluciones</summary>
            <AjustesInforme key={mes} informe={vigente} onGuardar={recargar} />
          </details>
        </>
      ) : !error && <div className="flex items-center justify-center gap-2 p-14 text-sm" role="status">
        <Spinner /> Cargando el cierre del mes…
      </div>}
    </div>
  );
}

function AjustesInforme({ informe, onGuardar }: {
  informe: InformeMensualResponse; onGuardar: () => void;
}) {
  const [panel, setPanel] = useState<'corte' | 'devoluciones'>();
  return (
    <div className="mt-3 space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setPanel('corte')}>Corte de inventario</Button>
        <Button variant="outline" onClick={() => setPanel('devoluciones')}>Devoluciones de ventas</Button>
        <a className="self-center px-2 text-sm font-bold text-yeikar-secondary underline" href="/cuentas">Movimientos de caja</a>
      </div>
      {panel === 'corte' && <CorteInventario mes={informe.mes} onGuardar={onGuardar} />}
      {panel === 'devoluciones' && <Devoluciones informe={informe} onGuardar={onGuardar} />}
    </div>
  );
}

function CorteInventario({ mes, onGuardar }: { mes: string; onGuardar: () => void }) {
  const [conceptos, setConceptos] = useState<ConceptoReporte[]>([]);
  const [valores, setValores] = useState<Record<number, { inicial: string; final: string; moneda: number }>>({});
  const [nuevo, setNuevo] = useState('');
  const [seccion, setSeccion] = useState('INVENTARIO');
  const [mensaje, setMensaje] = useState('');
  const [ocupado, setOcupado] = useState(true);

  const cargar = async () => {
    const [catalogo, guardados] = await Promise.all([
      reportesService.getConceptos(), reportesService.getValoresMensuales(mes),
    ]);
    setConceptos(catalogo.filter((concepto) => concepto.activo));
    setValores(Object.fromEntries(guardados.map((valor) => [
      valor.concepto_id, { inicial: String(valor.valor_inicial), final: String(valor.valor_final), moneda: valor.moneda_id },
    ])));
  };

  const ejecutar = async (accion: () => Promise<unknown>, actualizar = false) => {
    setOcupado(true);
    setMensaje('');
    try {
      await accion();
      if (actualizar) onGuardar();
    } catch (error) {
      setMensaje(extractErrorMessage(error, 'No se pudo completar la operación.'));
    } finally {
      setOcupado(false);
    }
  };

  useEffect(() => { void ejecutar(cargar); }, [mes]);
  const valor = (id: number) => valores[id] ?? { inicial: '', final: '', moneda: 1 };
  const cambiar = (id: number, campo: 'inicial' | 'final', importe: string) =>
    setValores((actual) => ({ ...actual, [id]: { ...valor(id), [campo]: importe } }));

  const guardar = () => {
    const filas = conceptos.filter((c) => valor(c.id).inicial !== '' || valor(c.id).final !== '');
    if (!filas.length || filas.some((c) => valor(c.id).inicial === '' || valor(c.id).final === '')) {
      setMensaje('Indica el valor inicial y final de cada línea que quieras guardar (escribe 0 si corresponde).');
      return;
    }
    void ejecutar(() => reportesService.guardarValoresMensuales(mes, filas.map((c) => ({
      mes, concepto_id: c.id, valor_inicial: Number(valor(c.id).inicial),
      valor_final: Number(valor(c.id).final), moneda_id: valor(c.id).moneda,
    }))), true);
  };

  return (
    <div className="space-y-3">
      {mensaje && <p role="alert" className="text-sm text-red-800">{mensaje}</p>}
      {conceptos.map((c) => (
        <div key={c.id} className="grid items-center gap-2 sm:grid-cols-[1fr_8rem_8rem_auto]">
          <span className="text-sm font-semibold">{c.nombre}</span>
          <MontoInput aria-label={`Valor inicial de ${c.nombre}`} placeholder="Inicial" min="0" value={valor(c.id).inicial}
            onChange={(importe) => cambiar(c.id, 'inicial', importe)} />
          <MontoInput aria-label={`Valor final de ${c.nombre}`} placeholder="Final" min="0" value={valor(c.id).final}
            onChange={(importe) => cambiar(c.id, 'final', importe)} />
          <Button variant="outline" disabled={ocupado} onClick={() => {
            if (window.confirm(`¿Eliminar la línea «${c.nombre}» del catálogo?`)) {
              void ejecutar(async () => { await reportesService.eliminarConcepto(c.id); await cargar(); });
            }
          }}>Eliminar</Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Input value={nuevo} onChange={(e) => setNuevo(e.target.value)} placeholder="Nueva línea de inventario" />
        <select className="input w-auto" aria-label="Sección de la línea" value={seccion} onChange={(e) => setSeccion(e.target.value)}>
          <option value="INVENTARIO">Inventario</option><option value="OTRO">Otro</option>
        </select>
        <Button variant="outline" disabled={ocupado || !nuevo.trim()} onClick={() => void ejecutar(async () => {
          await reportesService.crearConcepto({ nombre: nuevo.trim(), seccion });
          setNuevo('');
          await cargar();
        })}>Agregar línea</Button>
        <Button onClick={guardar} disabled={ocupado || !conceptos.length}>Guardar corte</Button>
      </div>
    </div>
  );
}

function Devoluciones({ informe, onGuardar }: { informe: InformeMensualResponse; onGuardar: () => void }) {
  const [ventas, setVentas] = useState<Venta[]>([]);
  const [monedas, setMonedas] = useState<Moneda[]>([]);
  const [devoluciones, setDevoluciones] = useState<DevolucionVenta[]>([]);
  const [form, setForm] = useState({ venta_id: 0, fecha: hoyVE(), cantidad: '1', monto: '', moneda_id: 1, motivo: '', tasa: '' });
  const [ocupado, setOcupado] = useState(true);
  const [error, setError] = useState('');
  const ejecutar = async (accion: () => Promise<unknown>) => {
    setOcupado(true);
    setError('');
    try { await accion(); } catch (err) { setError(extractErrorMessage(err, 'No se pudo guardar la devolución.')); }
    finally { setOcupado(false); }
  };
  useEffect(() => {
    void ejecutar(async () => {
      const [opciones, divisas, filas] = await Promise.all([
        ventaService.getAll({ limite: 200 }), getMonedas(),
        reportesService.getDevoluciones({ fecha_desde: informe.desde, fecha_hasta: informe.hasta }),
      ]);
      setVentas(opciones);
      setMonedas(divisas);
      setDevoluciones(filas);
    });
  }, [informe.desde, informe.hasta]);
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      void ejecutar(async () => {
        await reportesService.crearDevolucion({
          venta_id: form.venta_id, fecha: form.fecha, cantidad: Number(form.cantidad), moneda_id: form.moneda_id,
          monto_devuelto: Number(form.monto), motivo: form.motivo || undefined, tasa_cambio: Number(form.tasa) || undefined,
        });
        onGuardar();
      });
    }}>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div className="grid gap-2 sm:grid-cols-3">
        <SearchSelect value={form.venta_id} placeholder="Venta" options={ventas.map((v) => ({
          value: v.id, label: `#${v.id} · ${v.cliente?.nombre ?? 'Sin cliente'}`,
        }))} onChange={(v) => {
          const venta = ventas.find((fila) => fila.id === Number(v));
          setForm({ ...form, venta_id: Number(v), moneda_id: venta?.moneda_id ?? 1 });
        }} />
        <Input aria-label="Fecha de devolución" type="date" value={form.fecha} onChange={(e) => setForm({ ...form, fecha: e.target.value })} />
        <Input aria-label="Cantidad devuelta" type="number" min="1" value={form.cantidad} onChange={(e) => setForm({ ...form, cantidad: e.target.value })} />
        <MontoInput aria-label="Monto devuelto" placeholder="Monto devuelto" value={form.monto} onChange={(monto) => setForm({ ...form, monto })} />
        <SearchSelect value={form.moneda_id} placeholder="Moneda" options={monedas.map((m) => ({
          value: m.id, label: m.codigo,
        }))} onChange={(v) => setForm({ ...form, moneda_id: Number(v) })} />
        <Input aria-label="Tasa manual de la devolución" type="number" step="0.000001" min="0" placeholder="Tasa manual a COP" value={form.tasa}
          onChange={(e) => setForm({ ...form, tasa: e.target.value })} />
        <Input placeholder="Motivo de la devolución" value={form.motivo} onChange={(e) => setForm({ ...form, motivo: e.target.value })} />
        <Button type="submit" disabled={ocupado || !form.venta_id || !(Number(form.monto) > 0)}>Registrar devolución</Button>
      </div>
      {devoluciones.map((fila) => (
        <div key={fila.id} className="flex items-center justify-between gap-2 border-t border-yeikar-tertiary pt-2 text-sm">
          <span>{fmtFechaVE(fila.fecha)} · Venta #{fila.venta_id} · {fmtNumero(fila.monto_devuelto, 2)} {fila.moneda?.codigo} · {fila.motivo}</span>
          <Button variant="outline" disabled={ocupado} onClick={() => {
            if (window.confirm(`¿Eliminar la devolución de la venta #${fila.venta_id}?`)) {
              void ejecutar(async () => { await reportesService.eliminarDevolucion(fila.id); onGuardar(); });
            }
          }}>Eliminar</Button>
        </div>
      ))}
    </form>
  );
}
