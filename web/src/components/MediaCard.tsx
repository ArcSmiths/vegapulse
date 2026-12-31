import { Disc3 } from 'lucide-react';

interface MediaCardProps {
  title: string;
  subtitle: string;
  imageUrl?: string | null;
  round?: boolean;
  initialFocus?: boolean;
  focusLeft?: string;
  onClick: () => void;
}

export function MediaCard({
  title,
  subtitle,
  imageUrl,
  round,
  initialFocus,
  focusLeft,
  onClick,
}: MediaCardProps) {
  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-initial={initialFocus ? 'true' : undefined}
      data-focus-left={focusLeft}
      className="media-card"
      onClick={onClick}
    >
      <div className="media-card-art-wrap" style={{ borderRadius: round ? '50%' : 12 }}>
        {imageUrl ? (
          <img
            src={imageUrl}
            alt=""
            loading="lazy"
            className={`media-card-art ${round ? 'round' : ''}`}
          />
        ) : (
          <div className="media-card-placeholder">
            <Disc3 size={42} />
          </div>
        )}
      </div>
      <div className="media-card-title">{title}</div>
      <div className="media-card-sub">{subtitle}</div>
    </button>
  );
}
