'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

const long = { staleTime: 5 * 60_000 };

export interface Option { id: number; name: string; [k: string]: any }

/** Managed lists used by dropdowns everywhere. Cached for a few minutes. */
export const useSources = () => useQuery({ queryKey: ['lookup', 'sources'], queryFn: () => api.get('/lead-sources', { active: true }).then((r) => r.data as Option[]), ...long });
export const useServices = () => useQuery({ queryKey: ['lookup', 'services'], queryFn: () => api.get('/services', { active: true }).then((r) => r.data as Option[]), ...long });
export const useLostReasons = () => useQuery({ queryKey: ['lookup', 'lost-reasons'], queryFn: () => api.get('/lost-reasons', { active: true }).then((r) => r.data as Option[]), ...long });
export const useTags = () => useQuery({ queryKey: ['lookup', 'tags'], queryFn: () => api.get('/tags').then((r) => r.data as Option[]), ...long });
export const useTeams = () => useQuery({ queryKey: ['lookup', 'teams'], queryFn: () => api.get('/teams').then((r) => r.data as Option[]), ...long });
export const usePipelines = () => useQuery({ queryKey: ['lookup', 'pipelines'], queryFn: () => api.get('/pipelines').then((r) => r.data as any[]), ...long });
export const useTemplates = () => useQuery({ queryKey: ['lookup', 'templates'], queryFn: () => api.get('/email-templates', { active: true }).then((r) => r.data as any[]), ...long });

/** Active users, for owner pickers. Only callers with leads:assign / users:view get the list; others get []. */
export function useUsers(enabled = true) {
  return useQuery({
    queryKey: ['lookup', 'users'],
    enabled,
    queryFn: () => api.get('/users', { active: true, limit: 200 }).then((r) => r.data as any[]).catch(() => []),
    ...long,
  });
}

export const useAppSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => api.get('/settings').then((r) => r.data as any), ...long });

export function useInvalidate() {
  const qc = useQueryClient();
  return (...keys: string[]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}
