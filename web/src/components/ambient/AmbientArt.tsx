import { Disc3, Radio } from 'lucide-react';

export function AmbientArt({ url, live }: { url?: string; live: boolean }) {
  if (url) return <img src={url} alt="" className="np-art" />;
  return live ? (
    <Radio className="station-symbol" />
  ) : (
    <Disc3 size={140} color="var(--text-muted)" aria-hidden="true" />
  );
}
