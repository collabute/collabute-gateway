import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
}

export interface StoredFile {
  storageUrl: string;
  publicUrl?: string;
  key: string;
  bucket: string;
  mimeType: string;
  size: number;
}

@Injectable()
export class FileStorageService {
  private readonly logger = new Logger(FileStorageService.name);
  private readonly s3Client: S3Client | null = null;
  private readonly bucket: string;
  private readonly documentsBucket: string | undefined;
  private readonly enabled: boolean;
  private readonly publicUrlBase: string | null;

  constructor(private readonly configService: ConfigService) {
    const endpoint = this.configService.get('S3_ENDPOINT');
    this.documentsBucket = this.configService.get('S3_DOCUMENTS_BUCKET');
    this.bucket = this.configService.get('S3_FEEDBACK_BUCKET') || 'feedback-attachments';
    this.publicUrlBase = this.configService.get('S3_PUBLIC_URL') || null;

    if (endpoint) {
      const accessKeyId = this.configService.get('S3_ACCESS_KEY');
      const secretAccessKey = this.configService.get('S3_SECRET_KEY');
      this.s3Client = new S3Client({
        endpoint,
        region: this.configService.get('S3_REGION') || 'auto',
        // Without static keys the SDK uses its default chain (the ECS task or EC2 instance role).
        ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
        forcePathStyle: this.configService.get('S3_URL_STYLE') !== 'virtual-host',
      });
      this.enabled = true;
      this.logger.log('S3 file storage configured');
    } else {
      this.enabled = false;
      this.logger.warn('S3 file storage not configured - file uploads will fail');
    }
  }

  async uploadDocument(organizationId: string, documentId: string, file: UploadedFile): Promise<StoredFile> {
    if (!this.s3Client || !this.documentsBucket) throw new Error('S3 storage not configured');
    const key = `documents/${organizationId}/${documentId}/original`;
    await this.s3Client.send(new PutObjectCommand({
      Bucket: this.documentsBucket, Key: key, Body: file.buffer, ContentType: file.mimetype,
      ContentDisposition: 'attachment',
    }));
    // Never expose a public URL for document originals.
    return { storageUrl: `s3://${this.documentsBucket}/${key}`, key, bucket: this.documentsBucket, mimeType: file.mimetype, size: file.buffer.length };
  }

  isDocumentStorageEnabled(): boolean { return this.enabled && Boolean(this.documentsBucket); }

  /** A /switch receipt, in the private documents bucket. Read back only through a short-lived signed URL. */
  async uploadSwitchReceipt(requestId: string, file: UploadedFile & { extension: string }): Promise<StoredFile> {
    if (!this.s3Client || !this.documentsBucket) throw new Error('S3 storage not configured');
    const key = `switch-receipts/${requestId}/receipt-${Date.now()}.${file.extension}`;
    await this.s3Client.send(new PutObjectCommand({
      Bucket: this.documentsBucket, Key: key, Body: file.buffer, ContentType: file.mimetype,
      ContentDisposition: `attachment; filename="receipt.${file.extension}"`,
    }));
    return { storageUrl: `s3://${this.documentsBucket}/${key}`, key, bucket: this.documentsBucket, mimeType: file.mimetype, size: file.buffer.length };
  }

  private storageLocation(storageUrl: string): { bucket: string; key: string } {
    const url = new URL(storageUrl);
    if (url.protocol !== 's3:' || ![this.bucket, this.documentsBucket].includes(url.hostname)) throw new Error('Invalid storage location');
    return { bucket: url.hostname, key: url.pathname.slice(1) };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Upload a feedback file attachment
   */
  async uploadFeedbackFile(
    organizationId: string,
    feedbackId: string,
    file: UploadedFile,
  ): Promise<StoredFile> {
    if (!this.s3Client) {
      throw new Error('S3 storage not configured');
    }

    const timestamp = Date.now();
    const safeFilename = this.sanitizeFilename(file.originalname);
    const key = `feedback/${organizationId}/${feedbackId}/${timestamp}-${safeFilename}`;

    await this.s3Client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
        ContentDisposition: `attachment; filename="${safeFilename}"`,
        Metadata: {
          'original-name': file.originalname,
          'organization-id': organizationId,
          'feedback-id': feedbackId,
        },
      }),
    );

    const storageUrl = `s3://${this.bucket}/${key}`;
    const publicUrl = this.publicUrlBase ? `${this.publicUrlBase}/${key}` : undefined;

    this.logger.debug(`Uploaded file: ${key}`);

    return {
      storageUrl,
      publicUrl,
      key,
      bucket: this.bucket,
      mimeType: file.mimetype,
      size: file.buffer.length,
    };
  }

  /**
   * Upload a schedule icon (AI-generated PNG)
   */
  async uploadScheduleIcon(
    organizationId: string,
    scheduleId: string,
    buffer: Buffer,
    mimeType = 'image/png',
  ): Promise<StoredFile> {
    if (!this.s3Client) {
      throw new Error('S3 storage not configured');
    }

    const key = `schedules/${organizationId}/${scheduleId}/icon.png`;

    await this.s3Client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: buffer,
        ContentType: mimeType,
        ContentDisposition: 'inline',
        Metadata: {
          'organization-id': organizationId,
          'schedule-id': scheduleId,
        },
      }),
    );

    const storageUrl = `s3://${this.bucket}/${key}`;
    const publicUrl = this.publicUrlBase ? `${this.publicUrlBase}/${key}` : undefined;

    this.logger.debug(`Uploaded schedule icon: ${key}`);

    return {
      storageUrl,
      publicUrl,
      key,
      bucket: this.bucket,
      mimeType,
      size: buffer.length,
    };
  }

  /**
   * Upload multiple feedback files
   */
  async uploadFeedbackFiles(
    organizationId: string,
    feedbackId: string,
    files: UploadedFile[],
  ): Promise<StoredFile[]> {
    const results: StoredFile[] = [];

    for (const file of files) {
      try {
        const result = await this.uploadFeedbackFile(organizationId, feedbackId, file);
        results.push(result);
      } catch (error) {
        this.logger.error(`Failed to upload file ${file.originalname}`, error);
        // Continue with other files
      }
    }

    return results;
  }

  /**
   * Download a file by storage URL
   */
  async downloadFile(storageUrl: string): Promise<Buffer> {
    if (!this.s3Client) {
      throw new Error('S3 storage not configured');
    }

    const { bucket, key } = this.storageLocation(storageUrl);

    const response = await this.s3Client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    );

    const stream = response.Body;
    if (!stream) {
      throw new Error('Empty response from S3');
    }

    const chunks: Uint8Array[] = [];
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }

    return Buffer.concat(chunks);
  }

  /**
   * Get a presigned URL for downloading a file
   */
  async getPresignedUrl(storageUrl: string, expiresIn = 3600): Promise<string> {
    if (!this.s3Client) {
      throw new Error('S3 storage not configured');
    }

    const { bucket, key } = this.storageLocation(storageUrl);

    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    });

    return getSignedUrl(this.s3Client, command, { expiresIn });
  }

  /**
   * Delete a file
   */
  async deleteFile(storageUrl: string): Promise<void> {
    if (!this.s3Client) {
      throw new Error('S3 storage not configured');
    }

    const { bucket, key } = this.storageLocation(storageUrl);

    await this.s3Client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    );

    this.logger.debug(`Deleted file: ${key}`);
  }

  /**
   * Sanitize filename for safe storage
   */
  private sanitizeFilename(filename: string): string {
    return filename
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/__+/g, '_')
      .substring(0, 100);
  }
}
