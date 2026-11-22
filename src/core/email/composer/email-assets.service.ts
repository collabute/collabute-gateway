import { BadRequestException, Injectable } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';

export const EMAIL_ASSET_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
export const EMAIL_ASSET_MAX_BYTES = 5 * 1024 * 1024;
const UPLOAD_URL_SECONDS = 300;

export interface AssetUploadRequest {
  folder: string;
  filename: string;
  contentType: string;
  size: number;
}

/** email/<folder>/<yyyymmdd>-<random>-<name>.<ext>, safe for a public URL. */
export function emailAssetKey(request: AssetUploadRequest, now = new Date()): string {
  const extension = EMAIL_ASSET_TYPES[request.contentType];
  if (!extension) throw new BadRequestException('Upload a PNG, JPEG, GIF or WebP image.');
  if (!Number.isFinite(request.size) || request.size <= 0 || request.size > EMAIL_ASSET_MAX_BYTES) {
    throw new BadRequestException('Images can be up to 5 MB.');
  }
  const folder = request.folder.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!folder) throw new BadRequestException('Choose a folder for the image.');
  const name =
    request.filename
      .replace(/\.[^.]*$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'image';
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `email/${folder}/${day}-${randomBytes(4).toString('hex')}-${name}.${extension}`;
}

/**
 * Presigned uploads to the public email assets bucket. Only keys under
 * email/ are publicly readable, and the signature pins the content type and
 * size, so the browser can upload exactly the image it asked for.
 */
@Injectable()
export class EmailAssetsService {
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor(configService: ConfigService) {
    this.bucket = configService.get('EMAIL_ASSETS_BUCKET') ?? 'collabute-email-assets';
    this.client = new S3Client({ region: configService.get('EMAIL_ASSETS_REGION') ?? 'us-east-1' });
  }

  async createUpload(request: AssetUploadRequest) {
    const key = emailAssetKey(request);
    const uploadUrl = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: request.contentType,
        ContentLength: request.size,
      }),
      { expiresIn: UPLOAD_URL_SECONDS, signableHeaders: new Set(['content-type', 'content-length']) },
    );
    return {
      uploadUrl,
      method: 'PUT' as const,
      headers: { 'Content-Type': request.contentType },
      publicUrl: `https://${this.bucket}.s3.amazonaws.com/${key}`,
      key,
      expiresInSeconds: UPLOAD_URL_SECONDS,
    };
  }
}
