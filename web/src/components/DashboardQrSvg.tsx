interface DashboardQrSvgProps {
  size?: number;
}

const QR_VIEW_SIZE = 33;
const QR_PATH = 'M2,2h7v1h-7zM10,2h1v1h-1zM12,2h1v1h-1zM14,2h3v1h-3zM20,2h1v1h-1zM24,2h7v1h-7zM2,3h1v1h-1zM8,3h1v1h-1zM12,3h3v1h-3zM18,3h1v1h-1zM24,3h1v1h-1zM30,3h1v1h-1zM2,4h1v1h-1zM4,4h3v1h-3zM8,4h1v1h-1zM10,4h1v1h-1zM12,4h2v1h-2zM15,4h1v1h-1zM19,4h1v1h-1zM21,4h1v1h-1zM24,4h1v1h-1zM26,4h3v1h-3zM30,4h1v1h-1zM2,5h1v1h-1zM4,5h3v1h-3zM8,5h1v1h-1zM12,5h2v1h-2zM15,5h3v1h-3zM19,5h2v1h-2zM22,5h1v1h-1zM24,5h1v1h-1zM26,5h3v1h-3zM30,5h1v1h-1zM2,6h1v1h-1zM4,6h3v1h-3zM8,6h1v1h-1zM11,6h2v1h-2zM15,6h1v1h-1zM19,6h2v1h-2zM24,6h1v1h-1zM26,6h3v1h-3zM30,6h1v1h-1zM2,7h1v1h-1zM8,7h1v1h-1zM10,7h2v1h-2zM13,7h1v1h-1zM15,7h1v1h-1zM19,7h2v1h-2zM22,7h1v1h-1zM24,7h1v1h-1zM30,7h1v1h-1zM2,8h7v1h-7zM10,8h1v1h-1zM12,8h1v1h-1zM14,8h1v1h-1zM16,8h1v1h-1zM18,8h1v1h-1zM20,8h1v1h-1zM22,8h1v1h-1zM24,8h7v1h-7zM12,9h3v1h-3zM17,9h1v1h-1zM21,9h2v1h-2zM2,10h1v1h-1zM4,10h1v1h-1zM8,10h2v1h-2zM13,10h1v1h-1zM17,10h2v1h-2zM22,10h1v1h-1zM25,10h1v1h-1zM28,10h1v1h-1zM30,10h1v1h-1zM3,11h1v1h-1zM5,11h1v1h-1zM9,11h1v1h-1zM12,11h1v1h-1zM14,11h1v1h-1zM17,11h6v1h-6zM24,11h2v1h-2zM29,11h2v1h-2zM3,12h1v1h-1zM5,12h2v1h-2zM8,12h3v1h-3zM13,12h1v1h-1zM15,12h1v1h-1zM17,12h6v1h-6zM26,12h3v1h-3zM30,12h1v1h-1zM2,13h3v1h-3zM7,13h1v1h-1zM10,13h1v1h-1zM13,13h2v1h-2zM20,13h1v1h-1zM25,13h1v1h-1zM27,13h1v1h-1zM4,14h1v1h-1zM6,14h1v1h-1zM8,14h4v1h-4zM13,14h4v1h-4zM18,14h1v1h-1zM20,14h2v1h-2zM24,14h2v1h-2zM30,14h1v1h-1zM2,15h4v1h-4zM7,15h1v1h-1zM9,15h1v1h-1zM12,15h2v1h-2zM15,15h1v1h-1zM17,15h3v1h-3zM21,15h2v1h-2zM24,15h2v1h-2zM29,15h2v1h-2zM3,16h1v1h-1zM6,16h1v1h-1zM8,16h2v1h-2zM12,16h3v1h-3zM17,16h1v1h-1zM21,16h1v1h-1zM25,16h1v1h-1zM30,16h1v1h-1zM2,17h1v1h-1zM7,17h1v1h-1zM10,17h3v1h-3zM15,17h1v1h-1zM17,17h1v1h-1zM21,17h1v1h-1zM23,17h3v1h-3zM2,18h1v1h-1zM8,18h1v1h-1zM10,18h1v1h-1zM12,18h1v1h-1zM15,18h1v1h-1zM17,18h1v1h-1zM21,18h1v1h-1zM24,18h1v1h-1zM30,18h1v1h-1zM3,19h1v1h-1zM9,19h1v1h-1zM12,19h3v1h-3zM17,19h2v1h-2zM21,19h5v1h-5zM28,19h3v1h-3zM2,20h3v1h-3zM6,20h1v1h-1zM8,20h1v1h-1zM10,20h2v1h-2zM13,20h5v1h-5zM20,20h5v1h-5zM26,20h2v1h-2zM30,20h1v1h-1zM4,21h3v1h-3zM10,21h4v1h-4zM16,21h1v1h-1zM20,21h3v1h-3zM25,21h1v1h-1zM2,22h2v1h-2zM5,22h1v1h-1zM8,22h1v1h-1zM11,22h2v1h-2zM14,22h5v1h-5zM22,22h6v1h-6zM29,22h1v1h-1zM10,23h1v1h-1zM14,23h6v1h-6zM22,23h1v1h-1zM26,23h3v1h-3zM30,23h1v1h-1zM2,24h7v1h-7zM10,24h3v1h-3zM17,24h2v1h-2zM22,24h1v1h-1zM24,24h1v1h-1zM26,24h1v1h-1zM30,24h1v1h-1zM2,25h1v1h-1zM8,25h1v1h-1zM15,25h1v1h-1zM18,25h1v1h-1zM20,25h1v1h-1zM22,25h1v1h-1zM26,25h1v1h-1zM29,25h2v1h-2zM2,26h1v1h-1zM4,26h3v1h-3zM8,26h1v1h-1zM12,26h1v1h-1zM14,26h2v1h-2zM17,26h2v1h-2zM21,26h7v1h-7zM30,26h1v1h-1zM2,27h1v1h-1zM4,27h3v1h-3zM8,27h1v1h-1zM11,27h2v1h-2zM14,27h2v1h-2zM17,27h3v1h-3zM22,27h2v1h-2zM26,27h3v1h-3zM30,27h1v1h-1zM2,28h1v1h-1zM4,28h3v1h-3zM8,28h1v1h-1zM10,28h2v1h-2zM16,28h2v1h-2zM19,28h1v1h-1zM21,28h3v1h-3zM26,28h1v1h-1zM29,28h2v1h-2zM2,29h1v1h-1zM8,29h1v1h-1zM12,29h2v1h-2zM15,29h4v1h-4zM20,29h4v1h-4zM27,29h1v1h-1zM2,30h7v1h-7zM10,30h2v1h-2zM13,30h3v1h-3zM18,30h1v1h-1zM20,30h1v1h-1zM22,30h1v1h-1zM24,30h1v1h-1zM26,30h2v1h-2zM30,30h1v1h-1z';

export function DashboardQrSvg({ size = 128 }: DashboardQrSvgProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${QR_VIEW_SIZE} ${QR_VIEW_SIZE}`}
      role="img"
      aria-label="QR code to open the Spotify Developer Dashboard"
      style={{
        borderRadius: 12,
        background: '#FFFFFF',
        flexShrink: 0,
        display: 'block',
      }}
    >
      <rect width={QR_VIEW_SIZE} height={QR_VIEW_SIZE} fill="#FFFFFF" />
      <path d={QR_PATH} fill="#080A0C" />
    </svg>
  );
}
