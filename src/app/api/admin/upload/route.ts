import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@server/modules/auth/auth-options';
import { resolveOperatorAccess } from '@server/modules/admin/guards';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateImageFile,
  verifyImageMagicBytes,
  getCloudinaryConfig,
  generateCloudinarySignature,
  generateSafeUploadFilename,
  getR2Config,
  uploadToR2, } from '@server/modules/upload/upload.service';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    // 1. Check Authentication & Authorization
    const session = await getServerSession(authOptions);
    if (!session?.user || !resolveOperatorAccess(session.user, 'products')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 2. Parse FormData
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json({ error: 'Dữ liệu tải lên không hợp lệ' }, { status: 400 });
    }

    const file = (formData.get('file') || formData.get('image')) as File | null;
    if (!file || typeof file === 'string' || !('size' in file)) {
      return NextResponse.json({ error: 'Vui lòng chọn file ảnh để tải lên' }, { status: 400 });
    }

    // 3. Validate file size and MIME type
    const validation = validateImageFile({
      size: file.size,
      type: file.type,
    });

    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    // 3b. Verify binary magic bytes to prevent disguised malicious files
    const arrayBuffer = await file.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);
    if (!verifyImageMagicBytes(fileBuffer)) {
      return NextResponse.json(
        { error: 'Nội dung file không phải là ảnh hợp lệ (JPG, PNG, WEBP, GIF)' },
        { status: 400 }
      );
    }

    // 4. Check Cloudflare R2 Configuration (Priority 1)
    const r2Config = getR2Config();
    const filename = generateSafeUploadFilename(file.name || 'image', file.type);

    if (r2Config) {
      try {
        const imageUrl = await uploadToR2(
          {
            fileBuffer,
            filename,
            contentType: file.type,
            folder: 'products',
          },
          r2Config
        );

        return NextResponse.json({
          url: imageUrl,
          success: true,
        });
      } catch (r2Error) {
        console.error('Cloudflare R2 upload error response:', r2Error);
        if (!getCloudinaryConfig()) {
          return NextResponse.json(
            { error: 'Tải ảnh lên Cloudflare R2 thất bại' },
            { status: 502 }
          );
        }
      }
    }

    // 5. Check Cloudinary Configuration (Fallback 1)
    const cloudinaryConfig = getCloudinaryConfig();
    if (!cloudinaryConfig && process.env.NODE_ENV === 'production') {
      return NextResponse.json({ error: 'Thiếu cấu hình Cloudinary cho môi trường production' }, { status: 503 });
    }

    if (cloudinaryConfig) {
      // Cloudinary upload mode
      const timestamp = Math.floor(Date.now() / 1000);
      const folder = 'products';

      const signature = generateCloudinarySignature(
        { folder, timestamp },
        cloudinaryConfig.apiSecret
      );

      const cloudinaryFormData = new FormData();
      cloudinaryFormData.append('file', file);
      cloudinaryFormData.append('api_key', cloudinaryConfig.apiKey);
      cloudinaryFormData.append('timestamp', timestamp.toString());
      cloudinaryFormData.append('folder', folder);
      cloudinaryFormData.append('signature', signature);

      const cloudinaryRes = await fetch(
        `https://api.cloudinary.com/v1_1/${cloudinaryConfig.cloudName}/image/upload`,
        {
          method: 'POST',
          body: cloudinaryFormData,
        }
      );

      const cloudinaryData = (await cloudinaryRes.json()) as {
        secure_url?: string;
        url?: string;
        error?: { message?: string };
      };

      if (!cloudinaryRes.ok || (!cloudinaryData.secure_url && !cloudinaryData.url)) {
        console.error('Cloudinary upload error response:', cloudinaryData);
        return NextResponse.json(
          { error: cloudinaryData.error?.message || 'Tải ảnh lên Cloudinary thất bại' },
          { status: 502 }
        );
      }

      const imageUrl = cloudinaryData.secure_url || cloudinaryData.url;
      return NextResponse.json({
        url: imageUrl,
        success: true,
      });
    }

    // 6. Local Storage Fallback (/public/uploads)
    const uploadsDir = path.join(process.cwd(), 'public', 'uploads');
    await fs.mkdir(uploadsDir, { recursive: true });

    const destinationPath = path.join(uploadsDir, filename);

    await fs.writeFile(destinationPath, fileBuffer);

    return NextResponse.json({
      url: `/uploads/${filename}`,
      success: true,
    });
  } catch (error: unknown) {
    console.error('Admin upload handler error:', error);
    const message = error instanceof Error ? error.message : 'Lỗi trong quá trình tải ảnh lên';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
