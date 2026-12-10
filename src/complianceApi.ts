import { api, authEvents, OfflineError } from './api';
import type { CompanyRecords, CompanySection, EvidenceFile, ItemState, Project, ProjectFacts, ProjectStatus } from '../shared/mcs';

export interface ProjectSummary {
  id: string;
  facts: ProjectFacts;
  closedAt?: string;
  updatedAt: string;
  createdAt: string;
  fileCount: number;
  status: ProjectStatus;
}

export const listProjects = () => api<ProjectSummary[]>('/api/projects');
export const listProjectsFull = () => api<Project[]>('/api/projects-full');
export const getProject = (id: string) => api<Project>(`/api/projects/${encodeURIComponent(id)}`);
export const createProject = (facts: Partial<ProjectFacts>) => api<Project>('/api/projects', { json: { facts } });
export const saveFacts = (id: string, facts: ProjectFacts) => api<Project>(`/api/projects/${encodeURIComponent(id)}/facts`, { method: 'PUT', json: { facts } });
export const setItem = (id: string, itemId: string, s: Pick<ItemState, 'status' | 'note'>) =>
  api<Project>(`/api/projects/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`, { json: s });
export const closeProject = (id: string) => api<Project>(`/api/projects/${encodeURIComponent(id)}/close`, { method: 'POST' });
export const reopenProject = (id: string) => api<Project>(`/api/projects/${encodeURIComponent(id)}/reopen`, { method: 'POST' });
export const deleteProject = (id: string) => api(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const deleteProjectFile = (id: string, fileId: string) => api(`/api/projects/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
export const projectFileUrl = (id: string, fileId: string) => `/api/projects/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`;

export const getCompany = () => api<CompanyRecords>('/api/compliance/company');
export const saveCompanySection = <K extends CompanySection>(section: K, value: CompanyRecords[K]) =>
  api<CompanyRecords>(`/api/compliance/company/${section}`, { method: 'PUT', json: { value } });
export const deleteCompanyFile = (fileId: string) => api(`/api/compliance/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
export const companyFileUrl = (fileId: string) => `/api/compliance/files/${encodeURIComponent(fileId)}`;

/** Upload one file as the raw request body */
async function upload(url: string, file: File): Promise<EvidenceFile> {
  let r: Response;
  try {
    r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
  } catch {
    throw new OfflineError();
  }
  if (r.status === 401) authEvents.dispatchEvent(new Event('unauthorized'));
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error ?? `Upload failed (${r.status})`);
  return body as EvidenceFile;
}

export const uploadProjectFile = (id: string, itemId: string, file: File) =>
  upload(`/api/projects/${encodeURIComponent(id)}/files?ref=${encodeURIComponent(itemId)}&name=${encodeURIComponent(file.name)}`, file);
export const uploadCompanyFile = (ref: string, file: File) =>
  upload(`/api/compliance/files?ref=${encodeURIComponent(ref)}&name=${encodeURIComponent(file.name)}`, file);
