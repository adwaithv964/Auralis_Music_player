import { useState } from 'react';
import { isPlaceholderImageUrl, upgradeTo500 } from '../../utils/artwork';
import styles from './ArtistAvatar.module.css';

interface ArtistAvatarProps {
  name: string;
  src?: string | null;
  className?: string;
}

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg, #4b6b49 0%, #243423 100%)',
  'linear-gradient(135deg, #7c5c38 0%, #3a2a19 100%)',
  'linear-gradient(135deg, #48627a 0%, #22303e 100%)',
  'linear-gradient(135deg, #7c4d3e 0%, #3a221b 100%)',
  'linear-gradient(135deg, #5e5478 0%, #2d273c 100%)',
];

function getArtistInitials(name: string): string {
  const words = name
    .replace(/\./g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'A';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ''}${words[words.length - 1]![0] ?? ''}`.toUpperCase();
}

function pickGradient(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length]!;
}

export function ArtistAvatar({ name, src = '', className }: ArtistAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const normalizedSrc = isPlaceholderImageUrl(src) ? '' : upgradeTo500(src);
  const showImage = Boolean(normalizedSrc) && failedSrc !== normalizedSrc;

  return (
    <div className={`${styles.wrap}${className ? ` ${className}` : ''}`}>
      {showImage ? (
        <img
          src={normalizedSrc}
          alt={name}
          className={styles.img}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(normalizedSrc)}
        />
      ) : (
        <div
          className={styles.initials}
          style={{ background: pickGradient(name) }}
          aria-hidden="true"
        >
          {getArtistInitials(name)}
        </div>
      )}
    </div>
  );
}
