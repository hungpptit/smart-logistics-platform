import React from 'react';
import { Package, User, Bot, Wallet } from 'lucide-react';
import { DashboardShell } from '../layouts/DashboardShell';
import type { MenuItem } from '../layouts/Sidebar';
import { OrderTab } from '../OrderTab';
import { CustomerChatTab } from './CustomerChatTab';
import { CustomerSettlementTab } from './CustomerSettlementTab';

interface CustomerDashboardProps {
  onBackToHome?: () => void;
}

export const CustomerDashboard: React.FC<CustomerDashboardProps> = ({ onBackToHome }) => {
  const menuItems: MenuItem[] = [
    {
      id: 'orders',
      label: 'Đơn hàng của tôi',
      icon: Package,
      component: OrderTab,
      allowed: true,
    },
    {
      id: 'settlements',
      label: 'Đối soát COD & Ngân hàng',
      icon: Wallet,
      component: CustomerSettlementTab,
      allowed: true,
      hideShellHeader: true,
    },
    {
      id: 'ai-chat',
      label: 'Trợ lý AI CSKH',
      icon: Bot,
      component: CustomerChatTab,
      allowed: true,
    },
    {
      id: 'profile',
      label: 'Hồ sơ cá nhân',
      icon: User,
      component: null, // Automatically handled by DashboardShell to render ProfileTab
      allowed: true,
    },
  ];

  return <DashboardShell menuItems={menuItems} onBackToHome={onBackToHome} />;
};
