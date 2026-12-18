import React, { useState, useEffect, lazy, Suspense } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthModal } from './features/auth/components/AuthModal';
import { ServicesGrid } from './features/pricing/components/ServicesGrid';
import { PricingCalculator } from './features/pricing/components/PricingCalculator';
import { Toast } from './components/ui/Toast';
import { Search, ArrowRight, X } from 'lucide-react';
import { Header } from './components/Header';
import { CONFIG } from './config';
import { io as socketIoClient } from 'socket.io-client';

// Heavy, role-specific screens are code-split so visitors of the public tracking
// page do not download the whole dashboard (maps, charts, xlsx, markdown...).
const AdminDashboard = lazy(() =>
  import('./features/dashboard/components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const PaymentResultPage = lazy(() =>
  import('./features/payment/components/PaymentResultPage').then((m) => ({ default: m.PaymentResultPage }))
);
const RegulationsPage = lazy(() =>
  import('./features/regulations/components/RegulationsPage').then((m) => ({ default: m.RegulationsPage }))
);

const PublicTrackingResult = lazy(() =>
  import('./features/tracking/components/PublicTrackingResult').then((m) => ({ default: m.PublicTrackingResult }))
);

const PageLoader: React.FC<{ label?: string }> = ({ label = 'Đang tải…' }) => (
  <div className="min-h-[50vh] flex items-center justify-center bg-slate-50" role="status" aria-live="polite">
    <div className="flex flex-col items-center gap-3 text-slate-500">
      <div className="h-8 w-8 rounded-full border-2 border-red-600 border-t-transparent animate-spin" />
      <span className="text-xs font-semibold tracking-wide">{label}</span>
    </div>
  </div>
);

const AppContent: React.FC = () => {
  const { user, isLoading: isAuthLoading } = useAuth();

  // Virtual Routing State
  const [view, setView] = useState<'landing' | 'pricing' | 'regulations' | 'dashboard' | 'payment-result'>('landing');

  // Modals & Popups State
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState('');
  const [toastType, setToastType] = useState<'success' | 'error'>('success');
  const [isToastVisible, setIsToastVisible] = useState(false);

  // Tracking Engine State
  const [trackingCode, setTrackingCode] = useState('');
  const [currentTracking, setCurrentTracking] = useState<any>(null);
  const [liveDriverPos, setLiveDriverPos] = useState<[number, number] | null>(null);
  const [isTrackingLoading, setIsTrackingLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Auto-redirect to dashboard when logged in, or landing when logged out, or payment-result if params exist
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pathname = window.location.pathname;
    if (params.get('apptransid') || params.get('app_trans_id') || pathname.includes('/payment-result')) {
      setView('payment-result');
      return;
    }
    if (user) {
      setView('dashboard');
    } else {
      setView('landing');
    }
  }, [user]);

  const triggerToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToastMessage(message);
    setToastType(type);
    setIsToastVisible(true);
    setTimeout(() => {
      setIsToastVisible(false);
    }, 4000);
  };

  const fetchTrackingData = async (codeToSearch: string, options?: { silent?: boolean }) => {
    const cleanCode = codeToSearch.trim().toUpperCase();
    const silent = Boolean(options?.silent);
    if (!cleanCode) {
      if (!silent) {
        // Inline error under the search box is enough; a toast would duplicate it.
        setSearchError('Vui lòng nhập mã vận đơn để tra cứu!');
      }
      return;
    }

    if (!silent) {
      setIsTrackingLoading(true);
      setSearchError(null);
    }

    try {
      // Query Backend Public Tracking API
      const res = await fetch(`${CONFIG.API_BASE_URL}/tracking/public/${encodeURIComponent(cleanCode)}`);
      const data = await res.json();

      if (res.ok && data.success && data.data) {
        const payload = data.data;
        setCurrentTracking(payload);
        setSearchError(null);
        if (payload.coordinates?.currentDriver) {
          setLiveDriverPos([payload.coordinates.currentDriver.lat, payload.coordinates.currentDriver.lng]);
        } else {
          setLiveDriverPos(null);
        }
        if (!silent) {
          triggerToast(`Đã tìm thấy thông tin vận đơn ${cleanCode}!`, 'success');
        }
      } else if (!silent) {
        const err = data.message || `Không tìm thấy mã đơn / mã vận đơn "${cleanCode}" trên hệ thống!`;
        setCurrentTracking(null);
        setLiveDriverPos(null);
        setSearchError(err);
      }
    } catch (err) {
      console.error('Error fetching tracking data:', err);
      if (!silent) {
        const networkErr = `Lỗi kết nối khi tra cứu mã "${cleanCode}". Vui lòng thử lại!`;
        setCurrentTracking(null);
        setLiveDriverPos(null);
        setSearchError(networkErr);
      }
    } finally {
      if (!silent) {
        setIsTrackingLoading(false);
      }
    }
  };

  // Socket.io Real-time Listener: cập nhật GPS tài xế lẫn trạng thái đơn/timeline & bản đồ khi hoàn thành chặng
  useEffect(() => {
    const activeCode = currentTracking?.code;
    if (!activeCode) return;

    const routeId = currentTracking?.routeId;
    const isTerminalStatus = ['DELIVERED', 'RETURNED', 'COMPLETED', 'CANCELLED'].includes(
      String(currentTracking?.status || '').toUpperCase()
    );

    const socketUrl = CONFIG.API_BASE_URL.replace('/api/v1', '').replace('/api', '');
    const socket = socketIoClient(socketUrl, {
      transports: ['websocket', 'polling'],
    });

    const joinRouteRoom = () => {
      if (routeId) {
        socket.emit('join:route', { routeId });
      }
    };

    socket.on('connect', joinRouteRoom);
    if (socket.connected) {
      joinRouteRoom();
    }

    socket.on('driver:location_changed', (data: any) => {
      if (isTerminalStatus || !routeId) return;
      if (!data || (data.routeId && data.routeId !== routeId)) return;
      const lat = Number(data.latitude);
      const lng = Number(data.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        setLiveDriverPos([lat, lng]);
      }
    });

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSilentRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void fetchTrackingData(activeCode, { silent: true });
      }, 250);
    };

    socket.on('routes_updated', scheduleSilentRefresh);
    socket.on('route:assigned', scheduleSilentRefresh);
    socket.on('route:reset', scheduleSilentRefresh);

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (routeId) {
        socket.emit('leave:route', { routeId });
      }
      socket.disconnect();
    };
  }, [currentTracking?.code, currentTracking?.routeId, currentTracking?.status]);

  const handleTrackSubmit = () => {
    fetchTrackingData(trackingCode);
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleTrackSubmit();
    }
  };

  // While a stored token is being verified, avoid flashing the public landing page
  // (with its "Đăng nhập" button) before switching to the dashboard.
  if (isAuthLoading && view !== 'payment-result') {
    return <PageLoader label="Đang tải phiên làm việc…" />;
  }

  // Render Payment Result Page for ZaloPay redirect callback
  if (view === 'payment-result') {
    return (
      <>
        <Suspense fallback={<PageLoader />}>
        <PaymentResultPage
          onGoHome={() => {
            window.history.replaceState({}, document.title, window.location.pathname.replace(/\/payment-result$/, '') || '/');
            setView(user ? 'dashboard' : 'landing');
          }}
          onGoDashboard={() => {
            window.history.replaceState({}, document.title, window.location.pathname.replace(/\/payment-result$/, '') || '/');
            setView(user ? 'dashboard' : 'landing');
          }}
        />
        </Suspense>
        <Toast
          message={toastMessage}
          type={toastType}
          isVisible={isToastVisible}
        />
      </>
    );
  }

  // Render Admin Dashboard if user is logged in and view mode is dashboard
  if (view === 'dashboard' && user) {
    return (
      <>
        <Suspense fallback={<PageLoader label="Đang tải bảng điều khiển…" />}>
          <AdminDashboard onBackToHome={() => setView('landing')} />
        </Suspense>
        <Toast
          message={toastMessage}
          type={toastType}
          isVisible={isToastVisible}
        />
      </>
    );
  }

  return (
    <>
      {/* Top Navigation Bar */}
      <Header
        view={view}
        setView={setView}
        setIsAuthOpen={setIsAuthOpen}
        triggerToast={triggerToast}
      />

      {view === 'landing' ? (
        <>
          {/* Hero & Tracking Input Section */}
          <section className="hero-section" id="tracking">
            <div className="hero-container">
              <span className="badge">MẠNG LƯỚI VẬN CHUYỂN THÔNG MINH</span>
              <h1 className="hero-title">Tra Cứu & Định Vị Đơn Hàng</h1>
              <p className="hero-subtitle">Theo dõi thời gian thực, trạng thái điều phối và trực quan hóa lộ trình cho chuỗi cung ứng doanh nghiệp.</p>

              <div className="tracking-box-container">
                <div className="tracking-search-bar">
                  <Search className="search-icon" size={17} />
                  <input
                    type="text"
                    placeholder="Nhập mã vận đơn tra cứu (VD: ORD-xxxxxxxxxx)..."
                    value={trackingCode}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTrackingCode(val);
                      if (!val.trim()) {
                        setCurrentTracking(null);
                        setLiveDriverPos(null);
                        setSearchError(null);
                      } else if (searchError) {
                        setSearchError(null);
                      }
                    }}
                    onKeyPress={handleKeyPress}
                  />
                  {trackingCode && (
                    <button
                      type="button"
                      onClick={() => {
                        setTrackingCode('');
                        setCurrentTracking(null);
                        setLiveDriverPos(null);
                        setSearchError(null);
                      }}
                      className="p-1 mr-1.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 transition-colors cursor-pointer"
                      title="Xóa tìm kiếm"
                    >
                      <X size={15} />
                    </button>
                  )}
                  <button className="btn btn-primary cursor-pointer disabled:opacity-50" onClick={handleTrackSubmit} disabled={isTrackingLoading}>
                    <span>{isTrackingLoading ? 'Đang tìm...' : 'Tra cứu ngay'}</span>
                    {!isTrackingLoading && <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />}
                  </button>
                </div>
              </div>

              {/* Inline Error Notice OUTSIDE the capsule */}
              {searchError && (
                <div className="mt-3.5 inline-flex items-center gap-2 bg-rose-950/85 border border-rose-500/40 text-rose-200 text-xs px-4 py-2 rounded-full font-medium shadow-lg backdrop-blur-md animate-fade-in">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping shrink-0"></span>
                  <span>{searchError}</span>
                </div>
              )}
            </div>
          </section>

          {/* Tracking Results Area (Modularized Component) */}
          {currentTracking && (
            <Suspense fallback={<PageLoader label="Đang tải bản đồ hành trình…" />}>
              <PublicTrackingResult currentTracking={currentTracking} liveDriverPos={liveDriverPos} />
            </Suspense>
          )}

          {/* Services offerings */}
          <ServicesGrid />
        </>
      ) : view === 'pricing' ? (
        <section id="pricing" className="pricing-calculator-section py-12 bg-[#F4F4F4] min-h-[calc(100vh-72px)] flex flex-col justify-start">
          <div className="container text-center mb-8">
            <h2 className="section-title text-[#161D25] font-bold uppercase tracking-wider mb-2" style={{ fontFamily: 'Montserrat', fontSize: '24px' }}>Ước Tính Chi Phí</h2>
            <p className="section-subtitle text-gray-500">Xem trước chi phí vận chuyển để đưa ra lựa chọn gói cước phù hợp nhất.</p>
          </div>
          <PricingCalculator
            onOpenAuth={() => setIsAuthOpen(true)}
            onGoToDashboard={() => setView('dashboard')}
          />
        </section>
      ) : view === 'regulations' ? (
        <Suspense fallback={<PageLoader />}>
          <RegulationsPage />
        </Suspense>
      ) : null}

      {/* Auth Modal popup */}
      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => setIsAuthOpen(false)}
        onSuccess={(msg) => triggerToast(msg, 'success')}
      />

      {/* Notification Toast */}
      <Toast message={toastMessage} type={toastType} isVisible={isToastVisible} />

      {/* Footer / About & Thesis Ownership */}
      <footer className="footer text-left">
        <div className="container">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 pb-6 border-b border-white/10">
            <div className="md:col-span-7 space-y-2 text-left">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-[#ff6b6b] bg-[#bc0100]/15 border border-[#bc0100]/30 px-2.5 py-1 rounded">
                About • Đồ án Tốt nghiệp Đại học
              </span>
              <h4 className="text-white font-bold text-sm uppercase tracking-wide pt-1">
                Học viện Công nghệ Bưu chính Viễn thông — Khoa Công nghệ Thông tin 2
              </h4>
              <p className="text-slate-300 text-xs leading-relaxed">
                Đề tài: <span className="text-white font-semibold">Xây dựng hệ thống điều vận giao hàng thông minh tích hợp tối ưu hóa tuyến đường, cảnh báo an toàn và trợ lý AI cho tài xế</span>
              </p>
            </div>

            <div className="md:col-span-5 space-y-1.5 text-left md:border-l md:border-white/10 md:pl-6">
              <p className="text-xs text-slate-300">
                <span className="text-slate-400 font-semibold">GVHD:</span>{' '}
                <span className="text-white font-bold">ThS. Nguyễn Thị Bích Nguyên</span>
              </p>
              <p className="text-xs text-slate-300 pt-1">
                <span className="text-slate-400 font-semibold">Nhóm sinh viên thực hiện:</span>{' '}
                <span className="text-[#ff6b6b] font-bold">C37</span>
              </p>
              <ul className="text-xs text-slate-300 space-y-0.5 pl-3 list-disc marker:text-[#bc0100]">
                <li>Phạm Tuấn Hưng — <span className="font-mono text-slate-200">N22DCCN037</span></li>
                <li>Hồ Thuận Kiều — <span className="font-mono text-slate-200">N22DCCN046</span></li>
                <li>Nguyễn Tấn Quý — <span className="font-mono text-slate-200">N22DCCN066</span></li>
              </ul>
            </div>
          </div>

          <div className="pt-5 text-center text-[11px] text-slate-400">
            &copy; 2026 Smart Logistics Platform • Nhóm C37 (PTIT - Khoa CNTT2). Thiết kế theo tiêu chuẩn hệ thống logistics doanh nghiệp, hỗ trợ bởi PostGIS &amp; Redis.
          </div>
        </div>
      </footer>
    </>
  );
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
};

export default App;
