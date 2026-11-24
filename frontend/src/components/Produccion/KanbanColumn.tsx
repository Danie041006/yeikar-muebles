import type { Area, EtapaProduccion } from '../../services/produccionService';
import KanbanCard, { type PedidoInfo } from './KanbanCard';

interface KanbanColumnProps {
  area: Area;
  stages: EtapaProduccion[];
  onCardClick: (stage: EtapaProduccion) => void;
  onStatusChange: (stageId: number, newStatus: string) => void;
  onPassToArea: (stage: EtapaProduccion) => void;
  updatingStageId: number | null;
  pedidoInfoPorOrden: Map<number, PedidoInfo>;
}

export default function KanbanColumn({ area, stages, onCardClick, onStatusChange, onPassToArea, updatingStageId, pedidoInfoPorOrden }: KanbanColumnProps) {
  return (
    <div
      className="flex flex-col min-h-[500px] w-[85vw] max-w-xs sm:max-w-none sm:w-72 snap-start bg-yeikar-tertiary/40 border border-yeikar-secondary-light/10 rounded-2xl p-3 sm:p-4 shadow-sm"
    >
      {/* Column Header */}
      <div className="flex items-center justify-between mb-4 border-b border-yeikar-secondary-light/5 pb-2">
        <h3 className="font-headline font-black text-yeikar-secondary tracking-tight">
          {area.nombre}
        </h3>
        <span className="bg-yeikar-secondary/10 text-yeikar-secondary text-xs font-bold font-mono px-2.5 py-0.5 rounded-full">
          {stages.length}
        </span>
      </div>

      {/* Card List */}
      <div className="flex-1 space-y-3 overflow-y-auto max-h-[600px] pr-1">
        {stages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 border border-dashed border-yeikar-secondary-light/10 rounded-xl p-4 text-center text-xs text-yeikar-neutral/40">
            <span>No hay etapas en esta área</span>
          </div>
        ) : (
          stages.map((stage) => (
            <KanbanCard
              key={stage.id}
              stage={stage}
              pedidoInfo={pedidoInfoPorOrden.get(stage.orden_produccion_id)}
              onClick={() => onCardClick(stage)}
              onStatusChange={onStatusChange}
              onPassToArea={onPassToArea}
              statusUpdating={updatingStageId === stage.id}
            />
          ))
        )}
      </div>
    </div>
  );
}
