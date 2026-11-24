import type { EtapaProduccion } from '../../services/produccionService';
import { TRANSICIONES_ETAPA, etiquetaOrden, nombreOrden } from './tipos';

/** Posición de una orden dentro de su pedido (pieza i de N). Evita confundir
 *  el número de orden de producción con el número de pedido. */
export type PedidoInfo = { pedidoId: number; indice: number; total: number };

interface KanbanCardProps {
  stage: EtapaProduccion;
  pedidoInfo?: PedidoInfo;
  onClick: () => void;
  onStatusChange: (stageId: number, newStatus: string) => void;
  onPassToArea: (stage: EtapaProduccion) => void;
  statusUpdating?: boolean;
}

export default function KanbanCard({ stage, pedidoInfo, onClick, onStatusChange, onPassToArea, statusUpdating = false }: KanbanCardProps) {
  const statusColors = {
    ASIGNADA: 'bg-blue-50 text-blue-700 border-blue-200',
    EN_PROCESO: 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse',
    PAUSADA: 'bg-red-50 text-red-700 border-red-200',
    COMPLETADA: 'bg-green-50 text-green-700 border-green-200',
  };

  return (
    <div
      className={`border rounded-xl p-4 shadow-sm hover:shadow-md transition-shadow cursor-default group relative overflow-hidden ${stage.estado === 'COMPLETADA' ? 'bg-gray-50 border-gray-200 opacity-75' : 'bg-white border-yeikar-secondary-light/10'}`}
    >
      {/* Top accent tag based on status */}
      <div
        className={`absolute top-0 left-0 right-0 h-1 ${
          stage.estado === 'EN_PROCESO'
            ? 'bg-amber-400'
            : stage.estado === 'PAUSADA'
            ? 'bg-red-400'
            : stage.estado === 'COMPLETADA'
            ? 'bg-green-400'
            : 'bg-blue-400'
        }`}
      />

      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="min-w-0">
          {pedidoInfo ? (
            <span
              className="text-[10px] font-mono font-bold text-yeikar-secondary flex items-center gap-1 flex-wrap"
              title={`El pedido #${pedidoInfo.pedidoId} tiene ${pedidoInfo.total} pieza(s) en producción; esta es la ${pedidoInfo.indice}.`}
            >
              PEDIDO #{pedidoInfo.pedidoId}
              <span className="text-yeikar-neutral/40 font-normal">· pieza {pedidoInfo.indice} de {pedidoInfo.total}</span>
            </span>
          ) : (
            <span className="text-[10px] font-mono font-bold text-yeikar-neutral/40">
              {etiquetaOrden(stage.orden)}
            </span>
          )}
          <span className="block text-[9px] font-mono text-yeikar-neutral/35">
            Orden de producción #{stage.orden_produccion_id}
          </span>
        </div>

        {/* Status selector: solo transiciones legales (la máquina de estados
            del backend rechaza el resto; antes se ofrecían las 4 siempre y el
            400 fallaba en silencio) */}
        <select
          value={stage.estado}
          disabled={statusUpdating || TRANSICIONES_ETAPA[stage.estado]?.length === 0}
          aria-label={`Estado de la etapa ${stage.id}`}
          onChange={(e) => {
            e.stopPropagation();
            onStatusChange(stage.id, e.target.value);
          }}
          className={`text-[10px] font-bold px-2 py-0.5 rounded border disabled:opacity-50 disabled:cursor-not-allowed ${
            statusColors[stage.estado]
          } focus:outline-none focus:ring-1 focus:ring-yeikar-primary cursor-pointer`}
        >
          {[stage.estado, ...(TRANSICIONES_ETAPA[stage.estado] || [])].map((st) => (
            <option key={st} value={st}>
              {st.replace('_', ' ')}
            </option>
          ))}
        </select>
      </div>

      {/* Client Name & Product Name */}
      <div onClick={onClick} className="cursor-pointer space-y-1.5">
        {stage.orden?.detalle_pedido?.pedido?.cliente?.nombre && (
          <div className="text-[11px] font-bold text-yeikar-primary bg-yeikar-primary/10 px-2 py-0.5 rounded-md w-fit flex items-center gap-1">
            <svg className="w-3 h-3 text-yeikar-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
            </svg>
            <span className="truncate max-w-[180px]">
              {stage.orden.detalle_pedido.pedido.cliente.nombre}
            </span>
          </div>
        )}
        {!stage.orden?.detalle_pedido && (
          <div className="text-[11px] font-bold text-yeikar-primary-dark bg-yeikar-primary/15 px-2 py-0.5 rounded-md w-fit flex items-center gap-1">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3l14 0 0 18-10-4-4 4z" />
            </svg>
            <span className="truncate max-w-[180px]">
              {etiquetaOrden(stage.orden)}
            </span>
          </div>
        )}

        <h4 className="font-headline font-bold text-yeikar-secondary text-sm group-hover:text-yeikar-primary transition-colors leading-tight">
          {nombreOrden(stage.orden)
            || (stage.orden_produccion_id
              ? `Orden de Producción #${stage.orden_produccion_id}`
              : 'Producto en Fabricación')}
        </h4>

        {stage.orden?.pieza_nombre && (
          <p className="text-[10px] text-yeikar-neutral/50 line-clamp-1" title="Juego al que pertenece esta pieza">
            {(stage.orden.detalle_pedido?.producto?.nombre
              || stage.orden.detalle_pedido?.descripcion_especifica
              || 'Juego completo')}
            {stage.orden.cantidad && Number(stage.orden.cantidad) > 1
              ? ` · ${Number(stage.orden.cantidad).toLocaleString('es-CO')} und`
              : ''}
          </p>
        )}

        {(stage.orden?.detalle_pedido?.ancho && stage.orden?.detalle_pedido?.largo) || (stage.orden?.ancho && stage.orden?.largo) ? (
          <p className="text-[10px] font-mono text-yeikar-neutral/50">
            {stage.orden.detalle_pedido?.ancho && stage.orden.detalle_pedido.largo
              ? `${stage.orden.detalle_pedido.ancho}m × ${stage.orden.detalle_pedido.largo}m`
              : `${stage.orden.ancho}m × ${stage.orden.largo}m`}
          </p>
        ) : null}

        {(stage.orden?.piezas?.length ?? 0) > 0 && (
          <p className={`text-[10px] font-mono font-bold ${
            stage.orden!.piezas!.every((p) => p.completada) ? 'text-emerald-600' : 'text-sky-700'
          }`}>
            Piezas {stage.orden!.piezas!.filter((p) => p.completada).length}/{stage.orden!.piezas!.length} listas
          </p>
        )}

        {stage.observaciones && (
          <p className="text-xs text-yeikar-neutral/60 line-clamp-2 italic">
            {stage.observaciones}
          </p>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between mt-3 pt-3 border-t border-yeikar-secondary-light/5">
        <div className="flex items-center gap-1.5 text-xs text-yeikar-neutral/50">
          <svg className="w-3.5 h-3.5 text-yeikar-neutral/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
          </svg>
          <span className="truncate max-w-[120px] font-medium">
            {stage.empleado_responsable
              ? `${stage.empleado_responsable.nombre}`
              : 'Sin asignar'}
          </span>
        </div>

        {stage.estado !== 'COMPLETADA' && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onPassToArea(stage);
            }}
            className="bg-yeikar-primary/10 text-yeikar-primary hover:bg-yeikar-primary hover:text-yeikar-neutral px-2.5 py-1.5 rounded-lg text-[10px] font-bold transition-colors"
          >
            → Pasar a Área
          </button>
        )}
      </div>
      {stage.asignados_adicionales?.length > 0 && (
        <div className="mt-2 text-[10px] text-yeikar-neutral/50">
          Adicionales: {stage.asignados_adicionales.map((asignado) =>
            asignado.empleado ? `${asignado.empleado.nombre}` : `#${asignado.empleado_id}`
          ).join(', ')}
        </div>
      )}
    </div>
  );
}
