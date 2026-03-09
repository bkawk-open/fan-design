import { RoomConfig } from '../types';

interface Props {
  room: RoomConfig;
  onChange: (room: RoomConfig) => void;
}

export function RoomInputs({ room, onChange }: Props) {
  const set = (key: keyof RoomConfig, value: string) => {
    const num = parseFloat(value);
    if (!isNaN(num) && num >= 0) {
      onChange({ ...room, [key]: num });
    }
  };

  return (
    <div className="panel">
      <div className="panel-title">Room</div>
      <div className="input-row">
        <label>Width</label>
        <div>
          <input
            type="number"
            value={room.width}
            onChange={(e) => set('width', e.target.value)}
            min={50}
            max={2000}
          />
          <span className="input-unit">cm</span>
        </div>
      </div>
      <div className="input-row">
        <label>Depth</label>
        <div>
          <input
            type="number"
            value={room.depth}
            onChange={(e) => set('depth', e.target.value)}
            min={50}
            max={2000}
          />
          <span className="input-unit">cm</span>
        </div>
      </div>
      <div className="input-row">
        <label>Height</label>
        <div>
          <input
            type="number"
            value={room.height}
            onChange={(e) => set('height', e.target.value)}
            min={100}
            max={500}
          />
          <span className="input-unit">cm</span>
        </div>
      </div>
      <div className="input-row">
        <label>Air changes</label>
        <div>
          <input
            type="number"
            value={room.airChanges}
            onChange={(e) => set('airChanges', e.target.value)}
            min={1}
            max={60}
            step={1}
          />
          <span className="input-unit">/hr</span>
        </div>
      </div>
    </div>
  );
}
