import { useRef } from 'react';
import { follow, useAudioFrame, type AudioSampler } from './useAudioFrame';

const SWEEP_DEG = 46;
const MARKS = [-20, -10, -7, -5, -3, 0, 3];
const RED_FROM = 5;
/** Even spacing reads better at TV distance than a true logarithmic scale. */
const markAngle = (index: number) => -SWEEP_DEG + (index * 2 * SWEEP_DEG) / (MARKS.length - 1);
const point = (angle: number, radius: number) => {
  const radians = ((angle - 90) * Math.PI) / 180;
  return [100 + radius * Math.cos(radians), 118 + radius * Math.sin(radians)] as const;
};
const arc = (from: number, to: number, radius: number) =>
  `M${point(from, radius).join(' ')}A${radius} ${radius} 0 0 1 ${point(to, radius).join(' ')}`;

const READINGS = {
  /** Overall loudness, moving slowly. */
  Average: {
    read: (audio: AudioSampler) => audio.getAudioLevel() * 1.9,
    rise: 0.16,
    fall: 0.1,
  },
  /** The loudest frequency range, which jumps up and falls back slowly. */
  Peak: {
    read: (audio: AudioSampler) => Math.max(0, ...audio.getAudioSpectrum(24)) ** 1.6,
    rise: 0.7,
    fall: 0.06,
  },
};

export function VuMeter({ label, audio }: { label: keyof typeof READINGS; audio: AudioSampler }) {
  const needle = useRef<SVGGElement>(null);
  const level = useRef(0);
  useAudioFrame(() => {
    const { read, rise, fall } = READINGS[label];
    level.current = follow(level.current, read(audio), rise, fall);
    if (needle.current)
      needle.current.style.transform = `rotate(${(level.current * 2 * SWEEP_DEG - SWEEP_DEG).toFixed(2)}deg)`;
  });
  return (
    <figure className="vu-meter">
      <svg viewBox="0 0 200 124" aria-hidden="true">
        <path className="vu-scale" d={arc(-SWEEP_DEG, markAngle(RED_FROM), 84)} />
        <path className="vu-scale hot" d={arc(markAngle(RED_FROM), SWEEP_DEG, 84)} />
        {MARKS.map((mark, i) => {
          const angle = markAngle(i);
          const [x1, y1] = point(angle, 84);
          const [x2, y2] = point(angle, 91);
          const [tx, ty] = point(angle, 100);
          const hot = i >= RED_FROM ? ' hot' : '';
          return (
            <g key={mark}>
              <line className={`vu-tick${hot}`} x1={x1} y1={y1} x2={x2} y2={y2} />
              <text className={`vu-mark${hot}`} x={tx} y={ty} textAnchor="middle">
                {mark > 0 ? `+${mark}` : Math.abs(mark)}
              </text>
            </g>
          );
        })}
        <g ref={needle} className="vu-needle">
          <line x1="100" y1="118" x2="100" y2="30" />
        </g>
        <circle className="vu-pivot" cx="100" cy="118" r="9" />
      </svg>
      <figcaption>{label}</figcaption>
    </figure>
  );
}
