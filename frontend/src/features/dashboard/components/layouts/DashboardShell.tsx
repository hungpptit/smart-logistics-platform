import React, { useState } from 'react';
import { useAuth } from '../../../../context/AuthContext';
import { Sidebar } from './Sidebar';
import type { MenuItem } from './Sidebar';
import { MobileHeader } from './MobileHeader';
import { ProfileTab } from '../profile/ProfileTab';
import { DashboardTabErrorBoundary } from './DashboardTabErrorBoundary';

/** Context label shown next to the role badge, adapted to who is signed in. */
const getWorkspaceLabel = (roles: string[]): string => {
  if (roles.includes('ADMIN')) return 'Bảng quản trị hệ thống';
  if (roles.includes('STAFF')) return 'Bảng điều hành bưu cục';
  if (roles.includes('SHIPPER') || roles.includes('DRIVER')) return 'Không gian tài xế';
  return 'Tài khoản khách hàng';
};

interface DashboardShellProps {
  menuItems: MenuItem[];
  defaultTabId?: string;
  onBackToHome?: () => void;
}

export const DashboardShell: React.FC<DashboardShellProps> = ({
  menuItems,
  defaultTabId = 'orders',
  onBackToHome,
}) => {
  const { user } = useAuth();
  const allowedMenuItems = menuItems.filter(item => item.allowed !== false);
  const [activeTab, setActiveTab] = useState<string>(defaultTabId);

  if (!user) {
    return (
      <div className="min-h-[400px] flex items-center justify-center bg-[#F4F4F4] font-montserrat">
        <div className="bg-white p-8 rounded-lg shadow-soft border border-[#e2e8f0] text-center max-w-md">
          <h3 className="text-lg font-bold text-[#bc0100] uppercase tracking-wider mb-2">Yêu cầu đăng nhập</h3>
          <p className="text-sm text-gray-500 mb-4">Vui lòng đăng nhập hệ thống để truy cập bảng điều khiển.</p>
        </div>
      </div>
    );
  }

  const currentTabItem = allowedMenuItems.find(item => item.id === activeTab) || allowedMenuItems[0];
  const resolvedActiveTab = currentTabItem?.id || activeTab;
  const CurrentTabComponent = currentTabItem?.component;
  const shouldHideHeader =
    Boolean(currentTabItem?.hideShellHeader) ||
    resolvedActiveTab === 'ai-chat' ||
    resolvedActiveTab === 'system-config';

  return (
    <div className="h-screen bg-[#F4F4F4] flex flex-col md:flex-row overflow-hidden font-montserrat">
      <Sidebar
        menuItems={allowedMenuItems}
        activeTab={resolvedActiveTab}
        setActiveTab={setActiveTab}
        onBackToHome={onBackToHome}
      />
      
      <MobileHeader
        menuItems={allowedMenuItems}
        activeTab={resolvedActiveTab}
        setActiveTab={setActiveTab}
        onBackToHome={onBackToHome}
      />

      <main
        className={`flex-1 ${
          resolvedActiveTab === 'ai-chat' ? 'p-3 md:p-5 gap-0' : 'p-6 md:p-8 gap-6'
        } flex flex-col overflow-y-auto`}
      >
        {/* Content Header Card (Ẩn với các tab đã tự tích hợp khung tiêu đề riêng qua hideShellHeader) */}
        {!shouldHideHeader && currentTabItem && (
          <div className="bg-white p-6 rounded-lg border border-[#e2e8f0] shadow-soft flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-[10px] font-extrabold bg-[#bc0100]/10 text-[#bc0100] px-2 py-0.5 rounded uppercase tracking-wider">
                  {user.roles.join(' | ')}
                </span>
                {user.roles.includes('STAFF') && (user.staffProfile?.assignedFacility || (user.managedFacilities && user.managedFacilities.length > 0)) && (
                  <>
                    <span className="text-gray-300">|</span>
                    <span className="text-[10px] font-bold text-gray-600 uppercase bg-gray-100 px-2 py-0.5 rounded">
                      Kho quản lý: {user.staffProfile?.assignedFacility?.facilityName || user.managedFacilities?.[0]?.facilityName}
                    </span>
                  </>
                )}
                <span className="text-gray-300">|</span>
                <span className="text-xs text-gray-400 font-medium">{getWorkspaceLabel(user.roles)}</span>
              </div>
              <h2 className="text-xl md:text-2xl font-extrabold text-[#161D25] uppercase tracking-wider">
                {currentTabItem.label}
              </h2>
            </div>
          </div>
        )}

        {/* Dynamic Tab Body (isolated per tab by Error Boundary) */}
        <DashboardTabErrorBoundary
          key={resolvedActiveTab}
          tabLabel={currentTabItem?.label || (resolvedActiveTab === 'profile' ? 'Hồ sơ cá nhân' : undefined)}
        >
          {resolvedActiveTab === 'profile' ? (
            <ProfileTab />
          ) : (
            CurrentTabComponent && <CurrentTabComponent />
          )}
        </DashboardTabErrorBoundary>
      </main>
    </div>
  );
};
