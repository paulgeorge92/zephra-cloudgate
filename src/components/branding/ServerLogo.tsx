'use client';

import { useState } from 'react';
import { Cloud } from 'lucide-react';

export default function ServerLogo({ src, className, iconClassName, fallbackClassName = 'bg-[#f38020]' }: {
  src?: string;
  className: string;
  iconClassName: string;
  fallbackClassName?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const showImage = !!src && src !== failedSrc;

  return (
    <div className={`flex shrink-0 items-center justify-center overflow-hidden ${className} ${showImage ? '' : fallbackClassName}`}>
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element -- The admin can select a remote or local preview URL.
        <img key={src} src={src} alt="" referrerPolicy="no-referrer" className="h-full w-full object-contain" onError={() => setFailedSrc(src)} />
      ) : (
        <Cloud aria-hidden="true" className={`${iconClassName} text-white`} />
      )}
    </div>
  );
}
