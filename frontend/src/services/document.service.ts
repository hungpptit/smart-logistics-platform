import { api } from './api';

export type DocumentCategory = 'general' | 'driver' | 'customer';

export interface DocumentSummary {
  id: string;
  name: string;
  fileName: string;
  category: DocumentCategory;
}

export interface DocumentDetail extends DocumentSummary {
  content: string;
}

export const documentService = {
  async getAllDocuments(): Promise<DocumentSummary[]> {
    const res = await api.get<DocumentSummary[]>('/documents', undefined, {
      cache: 'no-store',
    });
    return Array.isArray(res.data) ? res.data : [];
  },

  async getDocumentById(id: string): Promise<DocumentDetail> {
    const res = await api.get<DocumentDetail>(
      `/documents/${encodeURIComponent(id)}`,
      undefined,
      { cache: 'no-store' }
    );
    return res.data;
  },
};
