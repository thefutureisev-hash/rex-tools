import { api } from './api';
import type { MondayState, ProjectDetail, ProjectSummary } from '../shared/projects';

export const listPipeline = (refresh = false) =>
  api<{ projects: ProjectSummary[]; monday: MondayState }>(`/api/pipeline${refresh ? '?refresh=1' : ''}`);
export const getPipelineProject = (id: string) => api<ProjectDetail>(`/api/pipeline/${encodeURIComponent(id)}`);
export const linkToMonday = (id: string, mondayId: string) => api<ProjectDetail>(`/api/pipeline/${encodeURIComponent(id)}/link`, { json: { mondayId } });
