const express = require('express');
const multer = require('multer');
const { protect, authorize } = require('../middleware/auth');
const CertificateTemplate = require('../models/CertificateTemplate');
const { uploadFileToCloudinary } = require('../utils/uploadFileToCloudinary');

const router = express.Router();

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: Infinity, // No file size limit
  },
  fileFilter: (req, file, cb) => {
    // Only allow PDF files
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed. Only PDF files are allowed.'), false);
    }
  },
});

// @route   GET /api/settings/global-certificate-template
// @desc    Get global certificate template
// @access  Private (Super Admin, Admin)
router.get(
  '/global-certificate-template',
  protect,
  authorize('superadmin', 'admin'),
  async (req, res) => {
    try {
      const template = await CertificateTemplate.findOne().sort({ uploadedAt: -1 });

      if (!template) {
        return res.status(200).json({
          success: true,
          message: 'No certificate template found',
          data: {
            templateUrl: null,
          },
        });
      }

      res.status(200).json({
        success: true,
        message: 'Certificate template retrieved successfully',
        data: {
          templateUrl: template.templateUrl,
          fileType: template.fileType,
          fileName: template.fileName,
          uploadedAt: template.uploadedAt,
        },
      });
    } catch (error) {
      console.error('Get certificate template error:', error);
      res.status(500).json({
        success: false,
        message: 'Error retrieving certificate template',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/settings/global-certificate-template
// @desc    Upload global certificate template
// @access  Private (Super Admin only)
router.post(
  '/global-certificate-template',
  protect,
  authorize('superadmin'),
  upload.single('certificateTemplate'),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: 'Certificate template file is required',
        });
      }

      // Upload file to Cloudinary
      let templateUrl;
      try {
        const file = req.file;
        const result = await uploadFileToCloudinary(
          file.buffer,
          'lms-certificates/global-template',
          'raw' // PDF files use 'raw' resource type in Cloudinary
        );
        templateUrl = result.secure_url;
      } catch (uploadError) {
        return res.status(500).json({
          success: false,
          message: 'Error uploading certificate template',
          error: uploadError.message,
        });
      }

      // File type is always PDF
      const fileType = 'pdf';

      // Delete old template if exists
      await CertificateTemplate.deleteMany({});

      // Create new template
      const template = await CertificateTemplate.create({
        templateUrl,
        fileType,
        fileName: req.file.originalname,
        fileSize: req.file.size,
        uploadedBy: req.user._id,
      });

      res.status(201).json({
        success: true,
        message: 'Certificate template uploaded successfully',
        data: {
          templateUrl: template.templateUrl,
          fileType: template.fileType,
          fileName: template.fileName,
          uploadedAt: template.uploadedAt,
        },
      });
    } catch (error) {
      console.error('Upload certificate template error:', error);
      res.status(500).json({
        success: false,
        message: 'Error uploading certificate template',
        error: error.message,
      });
    }
  }
);

module.exports = router;

