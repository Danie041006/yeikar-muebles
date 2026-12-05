import { useEffect, useState } from 'react';
import { inventarioService, type CierreInventarioResponse } from '../../services/inventarioService';
import { hoyVE } from '../../utils/fechas';
import { extractErrorMessage } from '../../utils/format';
import { Button, Input, Spinner } from '../ui';
import CierreInventarioDetalle from './CierreInventarioDetalle';

function mesAnterior(mes: string) {
  const [year, month] = mes.split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

function mesSiguiente(mes: string) {
  const [year, month] = mes.split('-').map(Number);
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
}

export default function CierreInventarioTab() {
  const [mes, setMes] = useState(() => hoyVE().slice(0, 7));
  const [datos, setDatos] = useState<CierreInventarioResponse>();
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let activo = true;
    setCargando(true);
    setError('');
    inventarioService.getCierreInventario(mes)
      .then((respuesta) => { if (activo) setDatos(respuesta); })
      .catch((err) => { if (activo) setError(extractErrorMessage(err, 'No se pudo cargar el cierre de inventario.')); })
      .finally(() => { if (activo) setCargando(false); });
    return () => { activo = false; };
  }, [mes, version]);

  const maximo = hoyVE().slice(0, 7);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-yeikar-secondary-light/20 bg-white p-4">
        <div>
          <h2 className="font-headline text-xl font-extrabold text-yeikar-neutral">Cierre de inventario</h2>
          <p className="mt-1 text-sm text-yeikar-neutral/65">
            Productos de reventa y plásticos al último día del mes, valorizados a costo y a precio de venta.
            El mes en curso se muestra al día de hoy.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] font-headline font-bold tracking-[0.08em] text-yeikar-secondary/80">
            Mes del cierre
            <Input
              className="mt-1 block"
              type="month"
              lang="es"
              value={mes}
              max={maximo}
              onChange={(e) => { if (e.target.value) setMes(e.target.value); }}
            />
          </label>
          <Button variant="outline" onClick={() => setMes(mesAnterior(mes))}>Mes anterior</Button>
          <Button
            variant="outline"
            disabled={mesSiguiente(mes) > maximo}
            onClick={() => setMes(mesSiguiente(mes))}
          >
            Mes siguiente
          </Button>
          <Button variant="ghost" onClick={() => setVersion((n) => n + 1)}>Recargar</Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-800">
          {error}
          <Button variant="outline" onClick={() => setVersion((n) => n + 1)}>Reintentar</Button>
        </div>
      )}

      {cargando ? (
        <div className="flex items-center justify-center gap-2 rounded-3xl border border-yeikar-secondary-light/10 bg-white p-16 text-sm" role="status">
          <Spinner /> Calculando el cierre…
        </div>
      ) : datos ? (
        <div className="rounded-3xl border border-yeikar-secondary-light/10 bg-white p-4 sm:p-5 shadow-sm">
          <CierreInventarioDetalle cierre={datos} />
        </div>
      ) : null}
    </div>
  );
}
