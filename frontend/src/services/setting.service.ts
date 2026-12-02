import { api } from './api';

export type SettingValueType = 'STRING' | 'INTEGER' | 'DECIMAL' | 'BOOLEAN' | 'JSON';
export type SettingCategory = 'AI' | 'ROUTING' | 'GPS' | 'SYSTEM' | 'MOBILE' | 'BUSINESS';

export interface SystemSettingItem {
  id: string;
  settingKey: string;
  settingValue: string;
  valueType: SettingValueType;
  category: SettingCategory;
  description: string | null;
  isEditable: boolean;
  isActive: boolean;
  updatedAt: string;
  updatedByName?: string | null;
}

export interface SettingUpdateInput {
  settingKey: string;
  settingValue: string;
}

export const settingService = {
  getSettings: async (): Promise<SystemSettingItem[]> => {
    const res = await api.get<SystemSettingItem[]>('/settings');
    return res.data || [];
  },

  updateSettings: async (settings: SettingUpdateInput[]): Promise<SystemSettingItem[]> => {
    const res = await api.patch<SystemSettingItem[]>('/settings', { settings });
    return res.data || [];
  },
};
