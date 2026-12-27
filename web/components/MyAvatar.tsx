'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Avatar } from './ui';

/** The signed-in person's own photo (round), or their initials when there is no photo. */
export function MyAvatar({ size = 28 }: { size?: number }) {
  const { user } = useAuth();
  const { data: blob } = useQuery({
    queryKey: ['my-photo', user?.id],
    queryFn: () => api.blob('/auth/me/photo'),
    enabled: !!user?.hasPhoto,
    staleTime: Infinity,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) { setUrl(null); return; }
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);

  if (user?.hasPhoto && url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={user.name} title={user.name} width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return <Avatar name={user?.name} size={size} />;
}
