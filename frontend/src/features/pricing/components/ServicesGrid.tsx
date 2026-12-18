import React from 'react';
import { PlaneTakeoff, Warehouse, Package, Snowflake } from 'lucide-react';

export const ServicesGrid: React.FC = () => {
  const services = [
    {
      title: 'Giao hàng Hỏa tốc 2h',
      desc: 'Giao siêu tốc nội tỉnh trong vòng 2 giờ cho tài liệu quan trọng, bưu phẩm gấp và hàng cần giao ngay.',
      cost: 'Từ 35.000 đ',
      icon: <PlaneTakeoff size={32} />,
    },
    {
      title: 'Giao hàng Tiêu chuẩn',
      desc: 'Vận chuyển đường bộ tối ưu chi phí, mạng lưới phân phối 3 cấp rộng khắp kèm xác nhận quét mã vạch.',
      cost: 'Từ 20.000 đ',
      icon: <Warehouse size={32} />,
    },
    {
      title: 'Giao hàng Tiết kiệm',
      desc: 'Giải pháp cước phí tối ưu nhất cho kiện hàng không gấp, giao toàn quốc từ 3–5 ngày qua trục tổng kho.',
      cost: 'Từ 15.000 đ',
      icon: <Package size={32} />,
    },
    {
      title: 'Vận chuyển Đông lạnh',
      desc: 'Vận chuyển kiểm soát nhiệt độ nghiêm ngặt bằng xe thùng lạnh và cảnh báo nhiệt độ liên tục cho thực phẩm, dược phẩm.',
      cost: 'Từ 60.000 đ',
      icon: <Snowflake size={32} />,
    },
  ];

  return (
    <section className="services-section" id="services">
      <div className="container !max-w-[1320px]">
        <div className="section-header">
          <h2 className="section-title">Các Dịch Vụ Vận Chuyển</h2>
          <p className="section-subtitle">Smart Logistics Platform cung cấp các giải pháp tối ưu hóa chi phí và thời gian giao nhận hàng.</p>
        </div>
        
        <div className="services-grid">
          {services.map((service, index) => (
            <div key={index} className="card service-card">
              <div className="service-accent-bar"></div>
              <div className="card-body">
                <div className="service-icon">{service.icon}</div>
                <h3 className="service-name text-[16px] font-extrabold text-[#161D25] tracking-tight mb-2 whitespace-nowrap">{service.title}</h3>
                <p className="service-desc text-[13.5px] leading-relaxed text-slate-600 mb-4">{service.desc}</p>
                <span className="service-cost text-sm font-bold text-[#bc0100]">{service.cost}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
