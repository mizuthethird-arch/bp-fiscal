import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ObjectStore } from '../ports/object-store.js';

export interface S3Settings {
  endpoint: string;
  /** Host written into signed links, the one a browser can reach. */
  publicEndpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

const client = (endpoint: string, settings: S3Settings) =>
  new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: settings.accessKey, secretAccessKey: settings.secretKey },
  });

/** The ObjectStore on the S3 API of SeaweedFS (PROVIDER_S3=mock) or Amazon S3. */
export function createS3ObjectStore(settings: S3Settings): ObjectStore {
  const writer = client(settings.endpoint, settings);
  const signer = client(settings.publicEndpoint, settings);
  return {
    async put(key, body, contentType, fileName) {
      await writer.send(
        new PutObjectCommand({
          Bucket: settings.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ContentDisposition: `attachment; filename="${fileName}"`,
        }),
      );
    },
    async remove(key) {
      await writer.send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: key }));
    },
    signedGetUrl: (key, seconds) =>
      getSignedUrl(signer, new GetObjectCommand({ Bucket: settings.bucket, Key: key }), { expiresIn: seconds }),
  };
}
