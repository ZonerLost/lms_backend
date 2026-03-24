const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const SuperAdminCourse = require('../models/SuperAdminCourse');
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
    // Allow images and PDFs
    const allowedMimes = [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/gif',
      'application/pdf',
    ];

    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`File type ${file.mimetype} is not allowed. Allowed types: images and PDF.`), false);
    }
  },
});

// @route   POST /api/super-admin-courses
// @desc    Create a new super admin course
// @access  Private (Super Admin only)
router.post(
  '/',
  protect,
  authorize('superadmin'),
  upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'certificateTemplate', maxCount: 1 }
  ]),
  [
    body('name')
      .trim()
      .notEmpty()
      .withMessage('Course name is required'),
    body('code')
      .trim()
      .notEmpty()
      .withMessage('Course code is required'),
    body('description')
      .trim()
      .notEmpty()
      .withMessage('Description is required'),
    body('category')
      .trim()
      .notEmpty()
      .withMessage('Category is required'),
    body('level')
      .trim()
      .notEmpty()
      .withMessage('Level is required')
      .isIn(['Beginner', 'Intermediate', 'Advanced'])
      .withMessage('Level must be Beginner, Intermediate, or Advanced'),
  ],
  async (req, res) => {
    try {
      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const {
        name,
        code,
        description,
        category,
        level,
        certificate,
        modules,
      } = req.body;

      // Check if course code already exists
      const existingCourse = await SuperAdminCourse.findOne({ code });
      if (existingCourse) {
        return res.status(400).json({
          success: false,
          message: 'Course code already exists',
        });
      }

      // Upload thumbnail if provided
      let thumbnailUrl = null;
      if (req.files && req.files.thumbnail && req.files.thumbnail[0]) {
        try {
          const result = await uploadFileToCloudinary(
            req.files.thumbnail[0].buffer,
            'lms-superadmin-courses/thumbnails',
            'image'
          );
          thumbnailUrl = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading thumbnail',
            error: uploadError.message,
          });
        }
      }

      // Upload certificate template if provided
      let certificateTemplateUrl = null;
      if (req.files && req.files.certificateTemplate && req.files.certificateTemplate[0]) {
        try {
          const file = req.files.certificateTemplate[0];
          const resourceType = file.mimetype === 'application/pdf' ? 'raw' : 'image';
          const result = await uploadFileToCloudinary(
            file.buffer,
            'lms-superadmin-courses/certificates',
            resourceType
          );
          certificateTemplateUrl = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading certificate template',
            error: uploadError.message,
          });
        }
      }

      // Parse modules if provided
      let parsedModules = [];
      if (modules) {
        try {
          parsedModules = typeof modules === 'string' ? JSON.parse(modules) : modules;
          // Ensure modules are valid ObjectIds
          parsedModules = parsedModules.filter(moduleId => {
            return mongoose.Types.ObjectId.isValid(moduleId);
          });
        } catch (error) {
          console.error('Error parsing modules:', error);
          parsedModules = [];
        }
      }

      // Create course
      const course = await SuperAdminCourse.create({
        name,
        code,
        description,
        category,
        level,
        thumbnail: thumbnailUrl,
        certificate: certificate === 'true' || certificate === true || certificate === 'yes',
        certificateTemplate: certificateTemplateUrl,
        modules: parsedModules,
        createdBy: req.user._id,
      });

      res.status(201).json({
        success: true,
        message: 'Course created successfully',
        data: {
          course,
        },
      });
    } catch (error) {
      console.error('Create super admin course error:', error);
      
      // Handle duplicate key error
      if (error.code === 11000) {
        return res.status(400).json({
          success: false,
          message: 'Course code already exists',
        });
      }

      res.status(500).json({
        success: false,
        message: 'Server error during course creation',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/super-admin-courses
// @desc    Get all super admin courses
// @access  Private (Super Admin and Admin)
router.get(
  '/',
  protect,
  authorize('superadmin', 'admin'),
  async (req, res) => {
    try {
      // Use lean() for faster queries, limit populate to essential fields only
      const courses = await SuperAdminCourse.find()
        .select('_id name code description category level thumbnail certificate certificateTemplate modules enrollmentCount createdAt')
        .populate('modules', 'title description')
        .lean()
        .sort({ createdAt: -1 });

      res.status(200).json({
        success: true,
        count: courses.length,
        data: courses,
      });
    } catch (error) {
      console.error('Get super admin courses error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/super-admin-courses/:id
// @desc    Get single super admin course
// @access  Private (Super Admin only)
router.get(
  '/:id',
  protect,
  authorize('superadmin'),
  async (req, res) => {
    try {
      const course = await SuperAdminCourse.findById(req.params.id)
        .populate('modules', 'title description')
        .populate('createdBy', 'name email');

      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      res.status(200).json({
        success: true,
        data: {
          course,
        },
      });
    } catch (error) {
      console.error('Get super admin course error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/super-admin-courses/:id
// @desc    Update super admin course
// @access  Private (Super Admin only)
router.put(
  '/:id',
  protect,
  authorize('superadmin'),
  upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'certificateTemplate', maxCount: 1 }
  ]),
  [
    body('name')
      .optional()
      .trim()
      .notEmpty()
      .withMessage('Course name cannot be empty'),
    body('code')
      .optional()
      .trim()
      .notEmpty()
      .withMessage('Course code cannot be empty'),
    body('level')
      .optional()
      .trim()
      .isIn(['Beginner', 'Intermediate', 'Advanced'])
      .withMessage('Level must be Beginner, Intermediate, or Advanced'),
  ],
  async (req, res) => {
    try {
      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const course = await SuperAdminCourse.findById(req.params.id);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      // Check if code is being updated and if it already exists
      if (req.body.code && req.body.code !== course.code) {
        const existingCourse = await SuperAdminCourse.findOne({ code: req.body.code });
        if (existingCourse) {
          return res.status(400).json({
            success: false,
            message: 'Course code already exists',
          });
        }
      }

      // Upload new thumbnail if provided
      let thumbnailUrl = course.thumbnail;
      if (req.files && req.files.thumbnail && req.files.thumbnail[0]) {
        try {
          const result = await uploadFileToCloudinary(
            req.files.thumbnail[0].buffer,
            'lms-superadmin-courses/thumbnails',
            'image'
          );
          thumbnailUrl = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading thumbnail',
            error: uploadError.message,
          });
        }
      }

      // Upload new certificate template if provided
      let certificateTemplateUrl = course.certificateTemplate;
      if (req.files && req.files.certificateTemplate && req.files.certificateTemplate[0]) {
        try {
          const file = req.files.certificateTemplate[0];
          const resourceType = file.mimetype === 'application/pdf' ? 'raw' : 'image';
          const result = await uploadFileToCloudinary(
            file.buffer,
            'lms-superadmin-courses/certificates',
            resourceType
          );
          certificateTemplateUrl = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading certificate template',
            error: uploadError.message,
          });
        }
      }

      // Parse modules if provided
      let parsedModules = course.modules;
      if (req.body.modules !== undefined) {
        try {
          parsedModules = typeof req.body.modules === 'string' ? JSON.parse(req.body.modules) : req.body.modules;
          // Ensure modules are valid ObjectIds
          parsedModules = parsedModules.filter(moduleId => {
            return mongoose.Types.ObjectId.isValid(moduleId);
          });
        } catch (error) {
          console.error('Error parsing modules:', error);
        }
      }

      // Update course
      const updateData = {
        ...req.body,
        thumbnail: thumbnailUrl,
        certificateTemplate: certificateTemplateUrl,
        modules: parsedModules,
      };

      // Handle certificate boolean
      if (req.body.certificate !== undefined) {
        updateData.certificate = req.body.certificate === 'true' || req.body.certificate === true || req.body.certificate === 'yes';
      }

      const updatedCourse = await SuperAdminCourse.findByIdAndUpdate(
        req.params.id,
        updateData,
        { new: true, runValidators: true }
      ).populate('modules', 'title description')
       .populate('createdBy', 'name email');

      res.status(200).json({
        success: true,
        message: 'Course updated successfully',
        data: {
          course: updatedCourse,
        },
      });
    } catch (error) {
      console.error('Update super admin course error:', error);
      
      // Handle duplicate key error
      if (error.code === 11000) {
        return res.status(400).json({
          success: false,
          message: 'Course code already exists',
        });
      }

      res.status(500).json({
        success: false,
        message: 'Server error during course update',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/super-admin-courses/:id
// @desc    Delete super admin course
// @access  Private (Super Admin only)
router.delete(
  '/:id',
  protect,
  authorize('superadmin'),
  async (req, res) => {
    try {
      const course = await SuperAdminCourse.findById(req.params.id);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      await SuperAdminCourse.findByIdAndDelete(req.params.id);

      res.status(200).json({
        success: true,
        message: 'Course deleted successfully',
      });
    } catch (error) {
      console.error('Delete super admin course error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

module.exports = router;

