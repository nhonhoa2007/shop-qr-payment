import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/server/modules/auth/password-hash.service.ts';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Bắt đầu khởi tạo dữ liệu mẫu phong phú cho hệ thống...');

  // 1. TẠO TÀI KHOẢN NGƯỜI DÙNG (USERS)
  const adminPassword = await hashPassword('admin123');
  const staffPassword = await hashPassword('staff123');
  const userPassword = await hashPassword('user123');

  const admin = await prisma.user.upsert({
    where: { email: 'admin@shop.com' },
    update: {
      passwordHash: adminPassword,
    },
    create: {
      email: 'admin@shop.com',
      passwordHash: adminPassword,
      name: 'Quản trị viên ShopQR',
      role: 'ADMIN',
      isVerified: true,
    },
  });

  const staff = await prisma.user.upsert({
    where: { email: 'staff@shop.com' },
    update: {
      passwordHash: staffPassword,
    },
    create: {
      email: 'staff@shop.com',
      passwordHash: staffPassword,
      name: 'Nguyễn Văn Vận Hành',
      role: 'STAFF',
      isVerified: true,
    },
  });

  // Gán permissions vận hành mặc định cho tài khoản Staff mẫu
  await prisma.staffPermission.deleteMany({ where: { userId: staff.id } });
  await prisma.staffPermission.createMany({
    data: [
      { userId: staff.id, permission: 'orders', grantedBy: admin.id },
      { userId: staff.id, permission: 'products', grantedBy: admin.id },
      { userId: staff.id, permission: 'shipments', grantedBy: admin.id },
      { userId: staff.id, permission: 'chat', grantedBy: admin.id },
      { userId: staff.id, permission: 'reviews', grantedBy: admin.id },
    ],
  });

  const customer1 = await prisma.user.upsert({
    where: { email: 'khachhang@gmail.com' },
    update: {
      passwordHash: userPassword,
    },
    create: {
      email: 'khachhang@gmail.com',
      passwordHash: userPassword,
      name: 'Trần Thị Mai',
      role: 'CUSTOMER',
      isVerified: true,
    },
  });

  const customer2 = await prisma.user.upsert({
    where: { email: 'hoangnam@gmail.com' },
    update: {
      passwordHash: userPassword,
    },
    create: {
      email: 'hoangnam@gmail.com',
      passwordHash: userPassword,
      name: 'Hoàng Nam',
      role: 'CUSTOMER',
      isVerified: true,
    },
  });

  const customer3 = await prisma.user.upsert({
    where: { email: 'lethu@gmail.com' },
    update: {
      passwordHash: userPassword,
    },
    create: {
      email: 'lethu@gmail.com',
      passwordHash: userPassword,
      name: 'Lê Thu Trang',
      role: 'CUSTOMER',
      isVerified: true,
    },
  });

  console.log('✅ Đã tạo 4 tài khoản người dùng (1 Admin, 3 Khách hàng)');

  // 2. TẠO DANH SÁCH SẢN PHẨM (PRODUCTS) VỚI ẢNH CHẤT LƯỢNG CAO
  const sampleProducts = [
    {
      name: 'Áo thun nam Cotton Organic',
      description: 'Áo thun cotton 100% tự nhiên dệt kim cao cấp, co giãn 4 chiều, thấm hút mồ hôi tối đa, form suông thời thượng.',
      price: 289000,
      image: 'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&w=600&q=80',
      category: 'Thời trang',
      stock: 45,
    },
    {
      name: 'Quần Jeans Slim Fit Wash',
      description: 'Quần jeans nam form ôm gọn tôn dáng, chất liệu denim pha spandex co giãn thoải mái, màu xanh chàm cổ điển.',
      price: 499000,
      image: 'https://images.unsplash.com/photo-1542272604-787c3835535d?auto=format&fit=crop&w=600&q=80',
      category: 'Thời trang',
      stock: 30,
    },
    {
      name: 'Giày Sneaker Running Pro',
      description: 'Giày thể thao siêu nhẹ, đế đệm khí EVA đàn hồi bảo vệ bàn chân, vải lưới dệt thoáng khí, phù hợp chạy bộ và dạo phố.',
      price: 790000,
      image: 'https://images.unsplash.com/photo-1542291026-7eec264c27ff?auto=format&fit=crop&w=600&q=80',
      category: 'Thời trang',
      stock: 25,
    },
    {
      name: 'Tai nghe chụp tai ANC Pro Wireless',
      description: 'Tai nghe Bluetooth 5.3 chống ồn chủ động cao cấp, màng loa 40mm âm bass sâu, đệm tai mút hoạt tính, thời lượng pin 40 giờ.',
      price: 1250000,
      image: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=600&q=80',
      category: 'Công nghệ',
      stock: 20,
    },
    {
      name: 'Đồng hồ thông minh Smart Sport Band',
      description: 'Màn hình AMOLED sắc nét tràn viền, theo dõi nhịp tim 24/7, SpO2, đo giấc ngủ, kháng nước chuẩn 5ATM khi bơi lội.',
      price: 890000,
      image: 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=600&q=80',
      category: 'Công nghệ',
      stock: 18,
    },
    {
      name: 'Bàn phím cơ không dây Custom 75%',
      description: 'Bàn phím cơ hotswap 3 chế độ kết nối (Type-C, 2.4Ghz, Bluetooth), switch linear êm ái, keycap PBT Doubleshot bền màu.',
      price: 1150000,
      image: 'https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=600&q=80',
      category: 'Công nghệ',
      stock: 12,
    },
    {
      name: 'Balo chống nước Laptop 15.6 inch',
      description: 'Chất liệu vải Oxford chống thấm nước đa lớp, ngăn đựng laptop đệm khí chống sốc, tích hợp cổng sạc USB tiện dụng.',
      price: 390000,
      image: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 35,
    },
    {
      name: 'Bình giữ nhiệt Inox 316 750ml',
      description: 'Inox y tế 316 an toàn sức khỏe, giữ nóng 12 giờ, giữ lạnh 24 giờ, nắp xoay chống tràn 100%, sơn tĩnh điện nhám cao cấp.',
      price: 245000,
      image: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 50,
    },
    {
      name: 'Kính râm Polarized chống tia UV400',
      description: 'Mắt kính phân cực chống lóa khi lái xe, gọng titanium siêu nhẹ và dẻo dai, thiết kế unisex thanh lịch.',
      price: 320000,
      image: 'https://images.unsplash.com/photo-1511499767150-a48a237f0083?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 40,
    },
    {
      name: 'Đèn bàn LED chống cận thông minh',
      description: 'Chỉ số hoàn màu CRI 95 tái tạo ánh sáng mặt trời, cảm ứng điều chỉnh 5 mức độ sáng và 3 dải nhiệt độ màu, hẹn giờ tắt.',
      price: 380000,
      image: 'https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=600&q=80',
      category: 'Gia dụng & Đời sống',
      stock: 22,
    },
    {
      name: 'Máy pha cà phê Espresso mini',
      description: 'Áp suất bơm 20 bar chiết xuất cà phê đậm đà chuẩn Ý, vòi đánh sữa tạo bọt mịn cho cappuccino và latte, kích thước nhỏ gọn.',
      price: 1850000,
      image: 'https://images.unsplash.com/photo-1517668808822-9ebb02f2a0e6?auto=format&fit=crop&w=600&q=80',
      category: 'Gia dụng & Đời sống',
      stock: 10,
    },
    {
      name: 'Bộ dao làm bếp thép Damascus 5 món',
      description: 'Thép vân Damascus 67 lớp siêu sắc bén, cán dao gỗ mun tự nhiên cầm chắc tay, bao gồm dao đầu bếp, dao thái và kéo cắt gà.',
      price: 920000,
      image: 'https://images.unsplash.com/photo-1593618998160-e34014e67546?auto=format&fit=crop&w=600&q=80',
      category: 'Gia dụng & Đời sống',
      stock: 15,
    },
    // ─── CÁC MẶT HÀNG GIÁ TRỊ NHỎ (<20K) PHỤC VỤ TEST TÍNH NĂNG NHANH ───
    {
      name: 'Sticker chống nước Logo ShopQR',
      description: 'Sticker vinyl cán màng mờ chống trầy xước và kháng nước 100%, dán laptop, mũ bảo hiểm, điện thoại cực chất.',
      price: 5000,
      image: 'https://images.unsplash.com/photo-1572375992501-4b0892d50c69?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 200,
    },
    {
      name: 'Móc khóa Mica Acrylic ShopQR',
      description: 'Móc khóa mica acrylic trong suốt in 2 mặt, khoen kim loại không gỉ, phụ kiện trang trí balo, chìa khóa nhỏ gọn.',
      price: 10000,
      image: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 150,
    },
    {
      name: 'Khăn lau kính Microfiber chuyên dụng',
      description: 'Sợi microfiber mật độ cao lau sạch bụi bẩn, dầu mỡ trên mắt kính, màn hình điện thoại, ống kính mà không để lại xơ vải.',
      price: 12000,
      image: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 100,
    },
    {
      name: 'Dây buộc cáp sạc Silicone thông minh',
      description: 'Chất liệu silicone dẻo dai đàn hồi cao, thiết kế nút bấm gài thông minh thu gọn dây cáp sạc và tai nghe tiện lợi.',
      price: 15000,
      image: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=600&q=80',
      category: 'Phụ kiện',
      stock: 120,
    },
    {
      name: 'Tất vớ cotton cổ ngắn Unisex thoáng khí',
      description: 'Chất liệu 95% cotton mềm mại thấm hút mồ hôi, co giãn 4 chiều, đệm gót chống tuột, kháng khuẩn khử mùi, phù hợp đi giày thể thao.',
      price: 19000,
      image: 'https://images.unsplash.com/photo-1586350977771-b3b0abd50c82?auto=format&fit=crop&w=600&q=80',
      category: 'Thời trang',
      stock: 80,
    },
  ];

  const createdProducts = [];
  for (const prod of sampleProducts) {
    const existing = await prisma.product.findFirst({ where: { name: prod.name } });
    if (existing) {
      const updated = await prisma.product.update({
        where: { id: existing.id },
        data: {
          price: prod.price,
          description: prod.description,
          category: prod.category,
          image: prod.image,
          stock: prod.stock,
        },
      });
      createdProducts.push(updated);
    } else {
      const p = await prisma.product.create({ data: prod });
      createdProducts.push(p);
    }
  }
  console.log(`✅ Đã đồng bộ ${createdProducts.length} sản phẩm danh mục phong phú`);

  // 2.1 TẠO BIẾN THỂ MẪU (PRODUCT VARIANTS)
  const shirt = createdProducts.find((p) => p.name.includes('Áo thun nam Cotton Organic'));
  if (shirt) {
    const shirtVariants = [
      { sku: 'AT-COTTON-DEN-M', title: 'Đen / Size M', color: 'Đen', size: 'M', price: 289000, stock: 15 },
      { sku: 'AT-COTTON-DEN-L', title: 'Đen / Size L', color: 'Đen', size: 'L', price: 289000, stock: 12 },
      { sku: 'AT-COTTON-DEN-XL', title: 'Đen / Size XL', color: 'Đen', size: 'XL', price: 299000, stock: 8 },
      { sku: 'AT-COTTON-TRANG-M', title: 'Trắng / Size M', color: 'Trắng', size: 'M', price: 289000, stock: 10 },
      { sku: 'AT-COTTON-TRANG-L', title: 'Trắng / Size L', color: 'Trắng', size: 'L', price: 289000, stock: 0 },
      { sku: 'AT-COTTON-TRANG-XL', title: 'Trắng / Size XL', color: 'Trắng', size: 'XL', price: 299000, stock: 5 },
    ];
    for (const v of shirtVariants) {
      await prisma.productVariant.upsert({
        where: { sku: v.sku },
        update: { price: v.price, stock: v.stock },
        create: { ...v, productId: shirt.id },
      });
    }
    console.log('✅ Đã tạo các biến thể đa thuộc tính (Size & Màu sắc) cho Áo thun nam');
  }

  const sneaker = createdProducts.find((p) => p.name.includes('Giày Sneaker'));
  if (sneaker) {
    const sneakerVariants = [
      { sku: 'SNK-PRO-40', title: 'Size 40', size: '40', price: 790000, stock: 10 },
      { sku: 'SNK-PRO-41', title: 'Size 41', size: '41', price: 790000, stock: 8 },
      { sku: 'SNK-PRO-42', title: 'Size 42', size: '42', price: 790000, stock: 7 },
    ];
    for (const v of sneakerVariants) {
      await prisma.productVariant.upsert({
        where: { sku: v.sku },
        update: { price: v.price, stock: v.stock },
        create: { ...v, productId: sneaker.id },
      });
    }
    console.log('✅ Đã tạo các biến thể kích thước cho Giày Sneaker');
  }

  // 2.2 TẠO BIẾN THỂ CHO CÁC MẶT HÀNG NHỎ (<20K)
  const cableTie = createdProducts.find((p) => p.name.includes('Dây buộc cáp sạc Silicone'));
  if (cableTie) {
    const cableVariants = [
      { sku: 'CAP-SILICONE-DEN', title: 'Màu Đen', color: 'Đen', price: 15000, stock: 40 },
      { sku: 'CAP-SILICONE-TRANG', title: 'Màu Trắng', color: 'Trắng', price: 15000, stock: 40 },
      { sku: 'CAP-SILICONE-XANH', title: 'Xanh Pastel', color: 'Xanh Pastel', price: 15000, stock: 40 },
    ];
    for (const v of cableVariants) {
      await prisma.productVariant.upsert({
        where: { sku: v.sku },
        update: { price: v.price, stock: v.stock },
        create: { ...v, productId: cableTie.id },
      });
    }
    console.log('✅ Đã tạo biến thể màu sắc cho Dây buộc cáp sạc Silicone');
  }

  const socks = createdProducts.find((p) => p.name.includes('Tất vớ cotton cổ ngắn'));
  if (socks) {
    const sockVariants = [
      { sku: 'SOCK-COTTON-TRANG', title: 'Trắng / FreeSize', color: 'Trắng', size: 'FreeSize', price: 19000, stock: 30 },
      { sku: 'SOCK-COTTON-DEN', title: 'Đen / FreeSize', color: 'Đen', size: 'FreeSize', price: 19000, stock: 30 },
      { sku: 'SOCK-COTTON-XAM', title: 'Xám / FreeSize', color: 'Xám', size: 'FreeSize', price: 19000, stock: 20 },
    ];
    for (const v of sockVariants) {
      await prisma.productVariant.upsert({
        where: { sku: v.sku },
        update: { price: v.price, stock: v.stock },
        create: { ...v, productId: socks.id },
      });
    }
    console.log('✅ Đã tạo biến thể màu sắc cho Tất vớ cotton cổ ngắn');
  }

  // 3. TẠO MÃ GIẢM GIÁ (COUPONS)
  const sampleCoupons = [
    {
      code: 'CHAOBAN',
      description: 'Giảm ngay 20.000đ cho đơn từ 100.000đ',
      discountType: 'FIXED' as const,
      discountValue: 20000,
      minOrderAmount: 100000,
      usageLimit: 500,
      usedCount: 14,
      startDate: new Date('2024-01-01'),
      endDate: new Date('2027-12-31'),
    },
    {
      code: 'GIAM10',
      description: 'Giảm 10% tối đa 50.000đ cho đơn từ 200.000đ',
      discountType: 'PERCENTAGE' as const,
      discountValue: 10,
      maxDiscount: 50000,
      minOrderAmount: 200000,
      usageLimit: 200,
      usedCount: 28,
      startDate: new Date('2024-01-01'),
      endDate: new Date('2027-12-31'),
    },
    {
      code: 'FREESHIP',
      description: 'Miễn phí vận chuyển toàn quốc cho mọi đơn hàng',
      discountType: 'FREE_SHIPPING' as const,
      discountValue: 0,
      minOrderAmount: 0,
      usageLimit: 1000,
      usedCount: 65,
      startDate: new Date('2024-01-01'),
      endDate: new Date('2027-12-31'),
    },
    {
      code: 'VIP2026',
      description: 'Ưu đãi đặc quyền giảm 50.000đ cho đơn hàng từ 500.000đ',
      discountType: 'FIXED' as const,
      discountValue: 50000,
      minOrderAmount: 500000,
      usageLimit: 100,
      usedCount: 8,
      startDate: new Date('2024-01-01'),
      endDate: new Date('2027-12-31'),
    },
  ];

  for (const c of sampleCoupons) {
    await prisma.coupon.upsert({
      where: { code: c.code },
      update: c,
      create: c,
    });
  }
  console.log(`✅ Đã tạo ${sampleCoupons.length} mã khuyến mại & voucher`);

  // 4. TẠO ĐƠN HÀNG MẪU ĐA TRẠNG THÁI (ORDERS, TRANSACTIONS & SHIPMENTS)
  const p1 = createdProducts[0]; // Áo thun 289k
  const p2 = createdProducts[1]; // Quần Jeans 499k
  const p3 = createdProducts[2]; // Giày 790k
  const p4 = createdProducts[3]; // Tai nghe 1250k
  const p5 = createdProducts[4]; // Đồng hồ 890k
  const p6 = createdProducts[5]; // Bàn phím 1150k
  const p7 = createdProducts[6]; // Balo 390k
  const p8 = createdProducts[7]; // Bình giữ nhiệt 245k

  // Cập nhật 1 sản phẩm có tồn kho thấp để kích hoạt cảnh báo Action Center thật
  await prisma.product.update({
    where: { id: p6.id },
    data: { stock: 2 },
  });

  const now = new Date();
  const todayMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 30);
  const todayAfternoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 15);
  const yesterdayMorning = new Date(now.getTime() - 24 * 60 * 60 * 1000 + 2 * 60 * 60 * 1000);
  const yesterdayEvening = new Date(now.getTime() - 24 * 60 * 60 * 1000 + 8 * 60 * 60 * 1000);
  const day3Ago = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  const day5Ago = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
  const day6Ago = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);

  // Đơn 1: Đặt 6 ngày trước - COMPLETED + PAID (Khách: Trần Thị Mai)
  const existingOrder1 = await prisma.order.findUnique({ where: { orderCode: 'DH100001' } });
  let order1 = existingOrder1;
  if (!order1) {
    order1 = await prisma.order.create({
      data: {
        orderCode: 'DH100001',
        userId: customer1.id,
        customerName: 'Trần Thị Mai',
        customerPhone: '0987654321',
        customerAddress: 'Số 45 Lê Duẩn, Quận 1, TP. Hồ Chí Minh',
        customerEmail: customer1.email,
        subtotal: 790000,
        shippingFee: 0,
        discountAmount: 0,
        totalAmount: 790000,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=790000&addInfo=DH100001',
        note: 'Giao trong giờ hành chính giúp mình',
        expiresAt: new Date(day6Ago.getTime() + 15 * 60 * 1000),
        createdAt: day6Ago,
        items: {
          create: [{ productId: p3.id, quantity: 1, price: p3.price }],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:MBB_20260905_100001',
        bankTransId: 'MBB_20260905_100001',
        orderId: order1.id,
        amount: 790000n,
        description: 'MBVCB.987654321.DH100001.TRAN THI MAI CHUYEN TIEN',
        bankName: 'MBBANK',
        status: 'APPLIED_ORDER',
        createdAt: day6Ago,
      },
    });

    await prisma.shipment.create({
      data: {
        orderId: order1.id,
        trackingCode: 'GHN9820001',
        carrier: 'GHN',
        shippingFee: 30000,
        status: 'DELIVERED',
        createdAt: day6Ago,
      },
    });
  }

  // Đơn 2: Đặt 5 ngày trước - COMPLETED + PAID (Khách: Hoàng Nam)
  const existingOrder2 = await prisma.order.findUnique({ where: { orderCode: 'DH100002' } });
  let order2 = existingOrder2;
  if (!order2) {
    order2 = await prisma.order.create({
      data: {
        orderCode: 'DH100002',
        userId: customer2.id,
        customerName: 'Hoàng Nam',
        customerPhone: '0912345678',
        customerAddress: '128 Cầu Giấy, Quận Cầu Giấy, Hà Nội',
        customerEmail: customer2.email,
        subtotal: 1250000,
        shippingFee: 0,
        discountAmount: 50000,
        couponCode: 'VIP2026',
        totalAmount: 1200000,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=1200000&addInfo=DH100002',
        note: 'Đóng gói kỹ tai nghe giúp shop',
        expiresAt: new Date(day5Ago.getTime() + 15 * 60 * 1000),
        createdAt: day5Ago,
        items: {
          create: [{ productId: p4.id, quantity: 1, price: p4.price }],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:VCB_20260907_100002',
        bankTransId: 'VCB_20260907_100002',
        orderId: order2.id,
        amount: 1200000n,
        description: 'DH100002 HOANG NAM THANH TOAN TAI NGHE',
        bankName: 'VIETCOMBANK',
        status: 'APPLIED_ORDER',
        createdAt: day5Ago,
      },
    });
  }

  // Đơn 3: Đặt 3 ngày trước - COMPLETED + PAID (Khách: Lê Thu Trang)
  const existingOrder3 = await prisma.order.findUnique({ where: { orderCode: 'DH100003' } });
  if (!existingOrder3) {
    await prisma.order.create({
      data: {
        orderCode: 'DH100003',
        userId: customer3.id,
        customerName: 'Lê Thu Trang',
        customerPhone: '0977889900',
        customerAddress: '88 Nguyễn Thị Minh Khai, Quận 3, TP. Hồ Chí Minh',
        customerEmail: customer3.email,
        subtotal: 679000,
        shippingFee: 0,
        discountAmount: 20000,
        couponCode: 'CHAOBAN',
        totalAmount: 659000,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=659000&addInfo=DH100003',
        expiresAt: new Date(day3Ago.getTime() + 15 * 60 * 1000),
        createdAt: day3Ago,
        items: {
          create: [
            { productId: p1.id, quantity: 1, price: p1.price },
            { productId: p7.id, quantity: 1, price: p7.price },
          ],
        },
      },
    });
  }

  // Đơn 4: Đặt HÔM QUA - SHIPPING + PAID (Khách: Hoàng Nam) có vận đơn GHN đang giao
  const existingOrder4 = await prisma.order.findUnique({ where: { orderCode: 'DH100004' } });
  if (!existingOrder4) {
    const o4 = await prisma.order.create({
      data: {
        orderCode: 'DH100004',
        userId: customer2.id,
        customerName: 'Hoàng Nam',
        customerPhone: '0912345678',
        customerAddress: '128 Cầu Giấy, Quận Cầu Giấy, Hà Nội',
        customerEmail: customer2.email,
        subtotal: 890000,
        shippingFee: 0,
        discountAmount: 0,
        totalAmount: 890000,
        status: 'SHIPPING',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=890000&addInfo=DH100004',
        expiresAt: new Date(yesterdayMorning.getTime() + 15 * 60 * 1000),
        createdAt: yesterdayMorning,
        items: {
          create: [{ productId: p5.id, quantity: 1, price: p5.price }],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:VCB_YESTERDAY_04',
        bankTransId: 'VCB_YESTERDAY_04',
        orderId: o4.id,
        amount: 890000n,
        description: 'ShopQR DH100004',
        bankName: 'VIETCOMBANK',
        status: 'APPLIED_ORDER',
        createdAt: yesterdayMorning,
      },
    });

    await prisma.shipment.create({
      data: {
        orderId: o4.id,
        trackingCode: 'GHN9821004',
        carrier: 'GHN',
        shippingFee: 30000,
        status: 'DELIVERING',
        createdAt: yesterdayMorning,
      },
    });
  }

  // Đơn 5: Đặt HÔM QUA - PROCESSING + PAID (Khách: Trần Thị Mai)
  const existingOrder5 = await prisma.order.findUnique({ where: { orderCode: 'DH100005' } });
  if (!existingOrder5) {
    const o5 = await prisma.order.create({
      data: {
        orderCode: 'DH100005',
        userId: customer1.id,
        customerName: 'Trần Thị Mai',
        customerPhone: '0987654321',
        customerAddress: 'Số 45 Lê Duẩn, Quận 1, TP. Hồ Chí Minh',
        customerEmail: customer1.email,
        subtotal: 499000,
        shippingFee: 30000,
        discountAmount: 0,
        totalAmount: 529000,
        status: 'PROCESSING',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=529000&addInfo=DH100005',
        expiresAt: new Date(yesterdayEvening.getTime() + 15 * 60 * 1000),
        createdAt: yesterdayEvening,
        items: {
          create: [{ productId: p2.id, quantity: 1, price: p2.price }],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:MBB_YESTERDAY_05',
        bankTransId: 'MBB_YESTERDAY_05',
        orderId: o5.id,
        amount: 529000n,
        description: 'ShopQR DH100005',
        bankName: 'MBBANK',
        status: 'APPLIED_ORDER',
        createdAt: yesterdayEvening,
      },
    });
  }

  // Đơn 6: Đặt HÔM NAY (Sáng) - PROCESSING + PAID qua VietQR (Khách: Lê Thu Trang)
  const existingOrder6 = await prisma.order.findUnique({ where: { orderCode: 'DH100006' } });
  if (!existingOrder6) {
    const o6 = await prisma.order.create({
      data: {
        orderCode: 'DH100006',
        userId: customer3.id,
        customerName: 'Lê Thu Trang',
        customerPhone: '0977889900',
        customerAddress: '88 Nguyễn Thị Minh Khai, Quận 3, TP. Hồ Chí Minh',
        customerEmail: customer3.email,
        subtotal: 578000,
        shippingFee: 0,
        discountAmount: 0,
        totalAmount: 578000,
        status: 'PROCESSING',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=578000&addInfo=DH100006',
        expiresAt: new Date(todayMorning.getTime() + 15 * 60 * 1000),
        createdAt: todayMorning,
        items: {
          create: [{ productId: p1.id, quantity: 2, price: p1.price }],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:PAYOS_TODAY_06',
        bankTransId: 'PAYOS_TODAY_06',
        orderId: o6.id,
        amount: 578000n,
        description: 'ShopQR DH100006',
        bankName: 'VIETQR_PAYOS',
        status: 'APPLIED_ORDER',
        createdAt: todayMorning,
      },
    });
  }

  // Đơn 7: Đặt HÔM NAY (Chiều) - CONFIRMED + PAID qua Ví Shop (Khách: Hoàng Nam)
  const existingOrder7 = await prisma.order.findUnique({ where: { orderCode: 'DH100007' } });
  if (!existingOrder7) {
    const o7 = await prisma.order.create({
      data: {
        orderCode: 'DH100007',
        userId: customer2.id,
        customerName: 'Hoàng Nam',
        customerPhone: '0912345678',
        customerAddress: '128 Cầu Giấy, Quận Cầu Giấy, Hà Nội',
        customerEmail: customer2.email,
        subtotal: 245000,
        shippingFee: 30000,
        discountAmount: 0,
        totalAmount: 275000,
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        expiresAt: new Date(todayAfternoon.getTime() + 15 * 60 * 1000),
        createdAt: todayAfternoon,
        items: {
          create: [{ productId: p8.id, quantity: 1, price: p8.price }],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:WALLET_TODAY_07',
        bankTransId: 'WALLET_TODAY_07',
        orderId: o7.id,
        amount: 275000n,
        description: 'Thanh toán qua ví nội bộ ShopQR',
        bankName: 'SHOP_WALLET',
        status: 'APPLIED_ORDER',
        createdAt: todayAfternoon,
      },
    });
  }

  // Đơn 8: Đặt HÔM NAY (Mới) - PENDING + UNPAID (Khách: Trần Thị Mai)
  const existingOrder8 = await prisma.order.findUnique({ where: { orderCode: 'DH100008' } });
  let o8 = existingOrder8;
  if (!o8) {
    o8 = await prisma.order.create({
      data: {
        orderCode: 'DH100008',
        userId: customer1.id,
        customerName: 'Trần Thị Mai',
        customerPhone: '0987654321',
        customerAddress: 'Số 45 Lê Duẩn, Quận 1, TP. Hồ Chí Minh',
        customerEmail: customer1.email,
        subtotal: 390000,
        shippingFee: 30000,
        discountAmount: 0,
        totalAmount: 420000,
        status: 'PENDING',
        paymentStatus: 'UNPAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=420000&addInfo=DH100008',
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        createdAt: new Date(),
        items: {
          create: [{ productId: p7.id, quantity: 1, price: p7.price }],
        },
      },
    });
  }

  // Tạo 1 giao dịch chuyển khoản chưa khớp (khách chuyển sai cú pháp) liên kết với đơn DH100008
  const existingUnmatched = await prisma.bankTransfer.findFirst({ where: { bankTransId: 'VCB_UNMATCHED_01' } });
  if (!existingUnmatched && o8) {
    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:VCB_UNMATCHED_01',
        bankTransId: 'VCB_UNMATCHED_01',
        orderId: o8.id,
        amount: 420000n,
        description: 'CK TIEN MUA BALO LE DUAN',
        bankName: 'VIETCOMBANK',
        status: 'PENDING_REVIEW',
        createdAt: new Date(),
      },
    });
  }

  // Đơn 9: Đặt HÔM QUA - COMPLETED + PAID mua hàng giá nhỏ (<20k) (Khách: Lê Thu Trang)
  const pSticker = createdProducts.find((p) => p.name.includes('Sticker'))!;
  const pCable = createdProducts.find((p) => p.name.includes('Dây buộc cáp'))!;
  const pKeychain = createdProducts.find((p) => p.name.includes('Móc khóa'))!;

  const existingOrder9 = await prisma.order.findUnique({ where: { orderCode: 'DH100009' } });
  let order9 = existingOrder9;
  if (!order9 && pSticker && pCable) {
    order9 = await prisma.order.create({
      data: {
        orderCode: 'DH100009',
        userId: customer3.id,
        customerName: 'Lê Thu Trang',
        customerPhone: '0977889900',
        customerAddress: '88 Nguyễn Thị Minh Khai, Quận 3, TP. Hồ Chí Minh',
        customerEmail: customer3.email,
        subtotal: 20000,
        shippingFee: 0,
        discountAmount: 0,
        totalAmount: 20000,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=20000&addInfo=DH100009',
        note: 'Đơn hàng test số tiền nhỏ 20k',
        expiresAt: new Date(yesterdayMorning.getTime() + 15 * 60 * 1000),
        createdAt: yesterdayMorning,
        items: {
          create: [
            { productId: pSticker.id, quantity: 1, price: 5000 },
            { productId: pCable.id, quantity: 1, price: 15000 },
          ],
        },
      },
    });

    await prisma.bankTransfer.create({
      data: {
        fingerprint: 'seed_bt:VCB_TEST_20K_09',
        bankTransId: 'VCB_TEST_20K_09',
        orderId: order9.id,
        amount: 20000,
        description: 'DH100009 LE THU TRANG TEST QR 20K',
        bankName: 'VIETCOMBANK',
        status: 'APPLIED_ORDER',
        createdAt: yesterdayMorning,
      },
    });

    await prisma.shipment.create({
      data: {
        orderId: order9.id,
        trackingCode: 'GHN9820009',
        carrier: 'GHN',
        shippingFee: 0,
        status: 'DELIVERED',
        createdAt: yesterdayMorning,
      },
    });
  }

  // Đơn 10: Đặt HÔM NAY - PENDING + UNPAID mua móc khóa 10k để TEST QUÉT QR HOẶC VÍ NHANH
  const existingOrder10 = await prisma.order.findUnique({ where: { orderCode: 'DH100010' } });
  if (!existingOrder10 && pKeychain) {
    await prisma.order.create({
      data: {
        orderCode: 'DH100010',
        userId: customer1.id,
        customerName: 'Trần Thị Mai',
        customerPhone: '0987654321',
        customerAddress: 'Số 45 Lê Duẩn, Quận 1, TP. Hồ Chí Minh',
        customerEmail: customer1.email,
        subtotal: 10000,
        shippingFee: 0,
        discountAmount: 0,
        totalAmount: 10000,
        status: 'PENDING',
        paymentStatus: 'UNPAID',
        qrContent: 'https://api.vietqr.io/image/970422-123456789-compact2.jpg?amount=10000&addInfo=DH100010',
        note: 'Đơn hàng sẵn sàng để test quét mã VietQR 10.000đ',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        createdAt: new Date(),
        items: {
          create: [{ productId: pKeychain.id, quantity: 1, price: 10000 }],
        },
      },
    });
  }

  console.log('✅ Đã tạo các đơn hàng mẫu kèm bản ghi đối soát giao dịch ngân hàng');

  // 5. TẠO ĐÁNH GIÁ VÀ NHẬN XÉT THỰC TẾ (REVIEWS)
  if (order1) {
    await prisma.review.upsert({
      where: {
        productId_userId_orderId: {
          productId: p3.id,
          userId: customer1.id,
          orderId: order1.id,
        },
      },
      update: {
        rating: 5,
        comment: 'Giày Sneaker đi rất êm và nhẹ chân, đế đệm EVA bám đường tốt không trơn trượt. Giao hàng nhanh, quét mã VietQR tự động xác nhận đơn ngay lập tức!',
        reply: 'Cảm ơn bạn Mai đã ủng hộ ShopQR! Chúc bạn có những buổi chạy bộ thật nhiều năng lượng cùng Sneaker Pro ạ ❤️',
      },
      create: {
        productId: p3.id,
        userId: customer1.id,
        orderId: order1.id,
        rating: 5,
        comment: 'Giày Sneaker đi rất êm và nhẹ chân, đế đệm EVA bám đường tốt không trơn trượt. Giao hàng nhanh, quét mã VietQR tự động xác nhận đơn ngay lập tức!',
        reply: 'Cảm ơn bạn Mai đã ủng hộ ShopQR! Chúc bạn có những buổi chạy bộ thật nhiều năng lượng cùng Sneaker Pro ạ ❤️',
      },
    });
  }

  if (order2) {
    await prisma.review.upsert({
      where: {
        productId_userId_orderId: {
          productId: p4.id,
          userId: customer2.id,
          orderId: order2.id,
        },
      },
      update: {
        rating: 5,
        comment: 'Chất âm tai nghe ANC Pro tuyệt vời trong tầm giá, chống ồn chủ động cách ly tiếng ồn môi trường rất tốt. Pin 40h nghe cả tuần mới phải sạc lại.',
        reply: 'Shop cảm ơn anh Nam rất nhiều! Tai nghe được bảo hành chính hãng 12 tháng nên anh cứ yên tâm trải nghiệm nhé!',
      },
      create: {
        productId: p4.id,
        userId: customer2.id,
        orderId: order2.id,
        rating: 5,
        comment: 'Chất âm tai nghe ANC Pro tuyệt vời trong tầm giá, chống ồn chủ động cách ly tiếng ồn môi trường rất tốt. Pin 40h nghe cả tuần mới phải sạc lại.',
        reply: 'Shop cảm ơn anh Nam rất nhiều! Tai nghe được bảo hành chính hãng 12 tháng nên anh cứ yên tâm trải nghiệm nhé!',
      },
    });
  }

  if (existingOrder3) {
    await prisma.review.upsert({
      where: {
        productId_userId_orderId: {
          productId: p1.id,
          userId: customer3.id,
          orderId: existingOrder3.id,
        },
      },
      update: {
        rating: 5,
        comment: 'Áo thun cotton dệt kim tự nhiên cực kỳ mát mẻ, form suông thời thượng mặc rất thoải mái. Giặt máy không bị xù lông hay bai dão.',
        reply: 'ShopQR cảm ơn bạn Trang nhiều nha! Shop luôn chú trọng chất liệu vải tự nhiên để mang lại cảm giác dễ chịu nhất ạ ❤️',
      },
      create: {
        productId: p1.id,
        userId: customer3.id,
        orderId: existingOrder3.id,
        rating: 5,
        comment: 'Áo thun cotton dệt kim tự nhiên cực kỳ mát mẻ, form suông thời thượng mặc rất thoải mái. Giặt máy không bị xù lông hay bai dão.',
        reply: 'ShopQR cảm ơn bạn Trang nhiều nha! Shop luôn chú trọng chất liệu vải tự nhiên để mang lại cảm giác dễ chịu nhất ạ ❤️',
      },
    });

    await prisma.review.upsert({
      where: {
        productId_userId_orderId: {
          productId: p7.id,
          userId: customer3.id,
          orderId: existingOrder3.id,
        },
      },
      update: {
        rating: 5,
        comment: 'Balo vải Oxford dày dặn chống nước tốt, ngăn laptop có đệm khí êm ái chống sốc. Quai đeo có đệm mút không bị đau vai khi mang nặng.',
        reply: 'Cảm ơn bạn Trang đã đánh giá chi tiết! Balo được thiết kế đa ngăn tiện dụng cho công việc và học tập hằng ngày đó ạ.',
      },
      create: {
        productId: p7.id,
        userId: customer3.id,
        orderId: existingOrder3.id,
        rating: 5,
        comment: 'Balo vải Oxford dày dặn chống nước tốt, ngăn laptop có đệm khí êm ái chống sốc. Quai đeo có đệm mút không bị đau vai khi mang nặng.',
        reply: 'Cảm ơn bạn Trang đã đánh giá chi tiết! Balo được thiết kế đa ngăn tiện dụng cho công việc và học tập hằng ngày đó ạ.',
      },
    });
  }

  if (order9 && pSticker && pCable) {
    await prisma.review.upsert({
      where: {
        productId_userId_orderId: {
          productId: pSticker.id,
          userId: customer3.id,
          orderId: order9.id,
        },
      },
      update: {
        rating: 5,
        comment: 'Sticker in hình sắc nét, màu tươi, có lớp màng bóng chống nước tốt. Mình dán mũ bảo hiểm đi mưa mấy hôm vẫn bám rất chắc.',
        reply: 'Cảm ơn bạn Trang đã yêu thích món quà nhỏ này của ShopQR nhé!',
      },
      create: {
        productId: pSticker.id,
        userId: customer3.id,
        orderId: order9.id,
        rating: 5,
        comment: 'Sticker in hình sắc nét, màu tươi, có lớp màng bóng chống nước tốt. Mình dán mũ bảo hiểm đi mưa mấy hôm vẫn bám rất chắc.',
        reply: 'Cảm ơn bạn Trang đã yêu thích món quà nhỏ này của ShopQR nhé!',
      },
    });

    await prisma.review.upsert({
      where: {
        productId_userId_orderId: {
          productId: pCable.id,
          userId: customer3.id,
          orderId: order9.id,
        },
      },
      update: {
        rating: 5,
        comment: 'Dây buộc cáp silicone mềm dẻo, nút cài chắc chắn. Bàn làm việc gọn gàng hẳn vì không còn dây cáp sạc lòng thòng. 15k quá rẻ!',
        reply: 'Dạ Shop cảm ơn bạn nhiều! Món phụ kiện nhỏ nhưng tiện ích lớn ạ ❤️',
      },
      create: {
        productId: pCable.id,
        userId: customer3.id,
        orderId: order9.id,
        rating: 5,
        comment: 'Dây buộc cáp silicone mềm dẻo, nút cài chắc chắn. Bàn làm việc gọn gàng hẳn vì không còn dây cáp sạc lòng thòng. 15k quá rẻ!',
        reply: 'Dạ Shop cảm ơn bạn nhiều! Món phụ kiện nhỏ nhưng tiện ích lớn ạ ❤️',
      },
    });
  }

  console.log('✅ Đã thêm các đánh giá thực tế và phản hồi từ Quản trị viên');

  // 6. TẠO DANH SÁCH YÊU THÍCH (WISHLIST)
  await prisma.wishlist.upsert({
    where: {
      userId_productId: {
        userId: customer1.id,
        productId: p4.id,
      },
    },
    update: {},
    create: {
      userId: customer1.id,
      productId: p4.id,
    },
  });

  await prisma.wishlist.upsert({
    where: {
      userId_productId: {
        userId: customer1.id,
        productId: createdProducts[4].id, // Đồng hồ thông minh
      },
    },
    update: {},
    create: {
      userId: customer1.id,
      productId: createdProducts[4].id,
    },
  });

  console.log('✅ Đã tạo sản phẩm yêu thích (Wishlist) mẫu');

  // 7. TẠO PHÒNG CHAT VÀ TIN NHẮN REALTIME (CHAT ROOM & MESSAGES)
  if (order1) {
    const existingRoom = await prisma.chatRoom.findFirst({
      where: { orderId: order1.id },
    });

    let roomId = existingRoom?.id;
    if (!roomId) {
      const room = await prisma.chatRoom.create({
        data: {
          orderId: order1.id,
          customerId: customer1.id,
          assignedStaffId: admin.id,
        },
      });
      roomId = room.id;

      await prisma.message.createMany({
        data: [
          {
            roomId,
            senderId: admin.id,
            content: 'Chào bạn Mai, đơn hàng DH100001 của bạn đã được xác nhận và đóng gói.',
            type: 'SYSTEM',
            isRead: true,
          },
          {
            roomId,
            senderId: customer1.id,
            content: 'Dạ shop ơi, cho mình hỏi giày này form chuẩn hay form nhỏ vậy ạ?',
            type: 'TEXT',
            isRead: true,
          },
          {
            roomId,
            senderId: admin.id,
            content: 'Dạ form chuẩn theo bảng size Việt Nam bạn nhé, bạn đi size 38 là vừa vặn thoải mái luôn ạ!',
            type: 'TEXT',
            isRead: true,
          },
          {
            roomId,
            senderId: customer1.id,
            content: 'Dạ cảm ơn shop, mình đã nhận được hàng và rất ưng ý ạ!',
            type: 'TEXT',
            isRead: true,
          },
        ],
      });
    }
  }

  // 8. TẠO THÔNG BÁO MẪU (NOTIFICATIONS)
  await prisma.notification.createMany({
    data: [
      {
        userId: admin.id,
        type: 'ORDER_CREATED',
        title: 'Đơn hàng mới: DH100003',
        message: 'Khách hàng Lê Thu Trang vừa đặt đơn hàng trị giá 659.000đ',
        isRead: false,
      },
      {
        userId: admin.id,
        type: 'PAYMENT_RECEIVED',
        title: 'Thanh toán thành công: DH100002',
        message: 'Ngân hàng VCB ghi nhận thanh toán 1.200.000đ cho đơn DH100002',
        isRead: true,
      },
      {
        userId: customer1.id,
        type: 'ORDER_COMPLETED',
        title: 'Đơn hàng đã giao thành công',
        message: 'Đơn hàng DH100001 của bạn đã được giao hoàn tất. Bạn hãy để lại đánh giá nhé!',
        isRead: true,
      },
    ],
  });

  console.log('✅ Đã tạo thông báo mẫu và lịch sử hội thoại chat hoàn chỉnh');
  console.log('\n🎉 KHỞI TẠO TOÀN BỘ DỮ LIỆU MẪU THÀNH CÔNG!');
  console.log('---------------------------------------------------------');
  console.log('👉 Tài khoản Admin: email "admin@shop.com" | pass "admin123"');
  console.log('👉 Tài khoản Khách: email "khachhang@gmail.com" | pass "user123"');
  console.log('👉 Tài khoản Khách: email "hoangnam@gmail.com" | pass "user123"');
  console.log('---------------------------------------------------------');
}

main()
  .catch((e) => {
    console.error('❌ Lỗi khi khởi tạo dữ liệu mẫu:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
