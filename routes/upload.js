const express = require('express');
const multer = require('multer');
const { protect } = require('../middleware/auth');
const uploadToCloudinary = require('../utils/uploadToCloudinary');
const { uploadFileToCloudinary } = require('../utils/uploadFileToCloudinary');

const router = express.Router();

// Configure multer to store files in memory
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB limit for videos
  },
  fileFilter: (req, file, cb) => {
    // Allow images, videos, and documents
    if (
      file.mimetype.startsWith('image/') ||
      file.mimetype.startsWith('video/') ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed. Only images, videos, and documents are allowed'), false);
    }
  },
});

// @route   POST /api/upload/profile-picture
// @desc    Upload profile picture to Cloudinary
// @access  Private
router.post('/profile-picture', protect, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload an image file',
      });
    }

    // Upload to Cloudinary
    const result = await uploadToCloudinary(req.file.buffer);

    res.status(200).json({
      success: true,
      message: 'Image uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
      },
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading image',
      error: error.message,
    });
  }
});

// @route   POST /api/upload/group-image
// @desc    Upload group image to Cloudinary
// @access  Private
router.post('/group-image', protect, upload.single('image'), async (req, res) => {
  try {
    console.log('Group image upload request received');
    console.log('Request file:', req.file ? {
      fieldname: req.file.fieldname,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      size: req.file.size,
      bufferLength: req.file.buffer?.length
    } : 'No file');
    
    if (!req.file) {
      console.log('No file in request');
      return res.status(400).json({
        success: false,
        message: 'Please upload an image file',
      });
    }

    console.log('Uploading to Cloudinary...');
    // Upload to Cloudinary with group-specific folder
    const result = await uploadFileToCloudinary(req.file.buffer, 'lms-groups', 'image');
    console.log('Upload successful:', result.secure_url);

    res.status(200).json({
      success: true,
      message: 'Group image uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
      },
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading image',
      error: error.message,
    });
  }
});

// @route   POST /api/upload/event-image
// @desc    Upload event image to Cloudinary
// @access  Private
router.post('/event-image', protect, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload an image file',
      });
    }

    // Upload to Cloudinary with event-specific folder
    const result = await uploadFileToCloudinary(req.file.buffer, 'lms-events', 'image');

    res.status(200).json({
      success: true,
      message: 'Event image uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
      },
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading image',
      error: error.message,
    });
  }
});

// @route   POST /api/upload/pharmacy-logo
// @desc    Upload pharmacy/client logo to Cloudinary
// @access  Private
router.post('/pharmacy-logo', protect, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload an image file',
      });
    }

    // Upload to Cloudinary with pharmacy-specific folder
    const result = await uploadFileToCloudinary(req.file.buffer, 'lms-pharmacies', 'image');

    res.status(200).json({
      success: true,
      message: 'Pharmacy logo uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
      },
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading logo',
      error: error.message,
    });
  }
});

// @route   POST /api/upload/video
// @desc    Upload video file to Cloudinary
// @access  Private
const uploadVideo = multer({
  storage: storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB limit for videos
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('video/')) {
      cb(null, true);
    } else {
      cb(new Error('Only video files are allowed'), false);
    }
  },
});

router.post('/video', protect, uploadVideo.single('video'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload a video file',
      });
    }

    // Upload to Cloudinary with video-specific folder
    const result = await uploadFileToCloudinary(req.file.buffer, 'lms-videos', 'video');

    res.status(200).json({
      success: true,
      message: 'Video uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        duration: result.duration || 0,
        width: result.width || 0,
        height: result.height || 0,
        bytes: result.bytes || 0,
      },
    });
  } catch (error) {
    console.error('Video upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading video',
      error: error.message,
    });
  }
});

// @route   POST /api/upload/video-thumbnail
// @desc    Upload video thumbnail to Cloudinary
// @access  Private
router.post('/video-thumbnail', protect, upload.single('thumbnail'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload an image file',
      });
    }

    // Upload to Cloudinary with video-thumbnail-specific folder
    const result = await uploadFileToCloudinary(req.file.buffer, 'lms-videos/thumbnails', 'image');

    res.status(200).json({
      success: true,
      message: 'Video thumbnail uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
      },
    });
  } catch (error) {
    console.error('Thumbnail upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading thumbnail',
      error: error.message,
    });
  }
});

// @route   POST /api/upload/document
// @desc    Upload document file to Cloudinary
// @access  Private
const uploadDocument = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit for documents
  },
  fileFilter: (req, file, cb) => {
    if (
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.mimetype.startsWith('text/')
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only document files (PDF, Word, Text) are allowed'), false);
    }
  },
});

router.post('/document', protect, uploadDocument.single('document'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload a document file',
      });
    }

    // Determine file type
    let fileType = 'pdf';
    if (req.file.mimetype === 'application/msword' || req.file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      fileType = 'doc';
    } else if (req.file.mimetype.startsWith('text/')) {
      fileType = 'txt';
    }

    // Upload to Cloudinary with document-specific folder
    const result = await uploadFileToCloudinary(req.file.buffer, 'lms-documents', 'raw');

    res.status(200).json({
      success: true,
      message: 'Document uploaded successfully',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        fileType: fileType,
        bytes: result.bytes || 0,
      },
    });
  } catch (error) {
    console.error('Document upload error:', error);
    res.status(500).json({
      success: false,
      message: 'Error uploading document',
      error: error.message,
    });
  }
});

module.exports = router;






