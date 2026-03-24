const cloudinary = require('../config/cloudinary');
const streamifier = require('streamifier');

/**
 * Upload file to Cloudinary
 * @param {Buffer} buffer - File buffer
 * @param {String} folder - Cloudinary folder path
 * @param {String} resourceType - 'image', 'video', 'raw' (for PDF, Word, etc.)
 * @param {Boolean} generateThumbnail - Whether to generate thumbnail (default: false)
 * @returns {Promise} Cloudinary upload result
 */
const uploadFileToCloudinary = (buffer, folder = 'lms-files', resourceType = 'auto', generateThumbnail = false) => {
  return new Promise((resolve, reject) => {
    // Determine resource type based on file extension or use provided type
    let uploadOptions = {
      folder: folder,
      resource_type: resourceType === 'auto' ? 'auto' : resourceType,
      timeout: 300000, // 5 minutes timeout
    };

    // For large files (especially videos), use chunk upload
    if (resourceType === 'video' || buffer.length > 10 * 1024 * 1024) {
      uploadOptions.chunk_size = 6000000; // 6MB chunks for large files
    }

    // For images, apply transformations
    if (resourceType === 'image' || resourceType === 'auto') {
      uploadOptions.transformation = [
        { quality: 'auto' },
      ];
    }

    // Generate thumbnail for images and videos if requested
    if (generateThumbnail && (resourceType === 'image' || resourceType === 'video')) {
      uploadOptions.eager = [
        {
          width: 200,
          height: 200,
          crop: 'fill',
          quality: 'auto',
          format: 'jpg',
        }
      ];
      uploadOptions.eager_async = false; // Generate synchronously
    }

    const uploadStream = cloudinary.uploader.upload_stream(
      uploadOptions,
      (error, result) => {
        if (error) {
          reject(error);
        } else {
          resolve(result);
        }
      }
    );

    streamifier.createReadStream(buffer).pipe(uploadStream);
  });
};

/**
 * Determine resource type from mimetype
 * @param {String} mimetype - File mimetype
 * @returns {String} Cloudinary resource type
 */
const getResourceType = (mimetype) => {
  if (mimetype.startsWith('image/')) {
    return 'image';
  } else if (mimetype.startsWith('video/')) {
    return 'video';
  } else if (mimetype.startsWith('audio/')) {
    // Cloudinary uses 'video' resource type for audio files
    return 'video';
  } else {
    // For PDF, Word docs, etc., use 'raw'
    return 'raw';
  }
};

/**
 * Delete file from Cloudinary
 * @param {String} publicId - Cloudinary public ID
 * @returns {Promise} Cloudinary deletion result
 */
const deleteFileFromCloudinary = (publicId) => {
  return new Promise((resolve, reject) => {
    cloudinary.uploader.destroy(publicId, (error, result) => {
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    });
  });
};

/**
 * Extract public_id, resource_type, and format from a Cloudinary URL
 * @param {String} fileUrl - Cloudinary URL
 * @returns {{ publicId: string, resourceType: string, format: string }} extracted values
 */
const parseCloudinaryUrl = (fileUrl) => {
  const urlParts = fileUrl.split('/upload/');
  if (urlParts.length !== 2) {
    throw new Error('Invalid Cloudinary URL format');
  }

  const resourceTypePart = urlParts[0];
  let filePart = urlParts[1];

  let resourceType = 'image';
  if (resourceTypePart.includes('/raw/')) {
    resourceType = 'raw';
  } else if (resourceTypePart.includes('/video/')) {
    resourceType = 'video';
  }

  filePart = filePart.replace(/^v\d+\//, '');
  filePart = decodeURIComponent(filePart);

  const lastSlashIndex = filePart.lastIndexOf('/');
  let publicId;
  let format = 'pdf';
  if (lastSlashIndex !== -1) {
    const lastPart = filePart.substring(lastSlashIndex + 1);
    const extMatch = lastPart.match(/\.([^.]+)$/);
    if (extMatch) format = extMatch[1].toLowerCase();
    const lastPartNoExt = lastPart.replace(/\.[^.]+$/, '');
    publicId = filePart.substring(0, lastSlashIndex + 1) + lastPartNoExt;
  } else {
    const extMatch = filePart.match(/\.([^.]+)$/);
    if (extMatch) format = extMatch[1].toLowerCase();
    publicId = filePart.replace(/\.[^.]+$/, '');
  }

  return { publicId, resourceType, format };
};

/**
 * Generate private download URL using Cloudinary API (api.cloudinary.com)
 * This works for restricted/private assets when signed delivery URLs return 401.
 * @param {String} fileUrl - Original Cloudinary URL
 * @param {Number} expiresIn - Expiration time in seconds (default: 1 hour)
 * @param {String} deliveryType - 'upload' | 'private' (default: 'upload')
 * @returns {String} Authenticated download URL
 */
const generatePrivateDownloadUrl = (fileUrl, expiresIn = 3600, deliveryType = 'upload') => {
  try {
    const { publicId, resourceType, format } = parseCloudinaryUrl(fileUrl);
    const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;

    // private_download_url uses api.cloudinary.com - works for restricted assets
    const downloadUrl = cloudinary.utils.private_download_url(publicId, format, {
      type: deliveryType,
      resource_type: resourceType,
      expires_at: expiresAt,
    });

    return downloadUrl;
  } catch (error) {
    console.error('Error generating private download URL:', error);
    throw error;
  }
};

/**
 * Generate signed URL for private Cloudinary file (res.cloudinary.com delivery)
 * @param {String} fileUrl - Original Cloudinary URL
 * @param {Number} expiresIn - Expiration time in seconds (default: 1 hour)
 * @returns {String} Signed URL
 */
const generateSignedUrl = (fileUrl, expiresIn = 3600) => {
  try {
    console.log('Generating signed URL for:', fileUrl);
    const { publicId, resourceType } = parseCloudinaryUrl(fileUrl);
    console.log('Extracted public ID:', publicId);

    // Generate signed URL with format parameter to ensure PDF
    const signedUrl = cloudinary.url(publicId, {
      resource_type: resourceType,
      type: 'upload',
      sign_url: true,
      secure: true,
      format: 'pdf',
      expires_at: Math.floor(Date.now() / 1000) + expiresIn
    });

    console.log('Generated signed URL:', signedUrl);
    return signedUrl;
  } catch (error) {
    console.error('Error generating signed URL:', error);
    throw error;
  }
};

module.exports = {
  uploadFileToCloudinary,
  getResourceType,
  deleteFileFromCloudinary,
  generateSignedUrl,
  generatePrivateDownloadUrl,
};

