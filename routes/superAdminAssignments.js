const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const SuperAdminAssignment = require('../models/SuperAdminAssignment');
const Course = require('../models/Course');
const Module = require('../models/Module');
const SuperAdminCourse = require('../models/SuperAdminCourse');
const { uploadFileToCloudinary, getResourceType, deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');

const router = express.Router();

// Configure multer for file uploads - accept any file type
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB limit
  },
});

// @route   POST /api/super-admin-assignments
// @desc    Create a new super admin assignment
// @access  Private (Super Admin only)
router.post(
  '/',
  protect,
  authorize('superadmin'),
  upload.single('file'),
  [
    body('title')
      .trim()
      .notEmpty()
      .withMessage('Title is required'),
    body('description')
      .trim()
      .notEmpty()
      .withMessage('Description is required'),
    body('course')
      .notEmpty()
      .withMessage('Course is required'),
    body('dueDate')
      .notEmpty()
      .withMessage('Due date is required'),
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
        title,
        description,
        course,
        dueDate,
        status,
      } = req.body;

      // Upload file to Cloudinary if provided
      let fileUrl = null;
      let filePublicId = null;
      let fileName = null;
      let fileType = null;
      let fileSize = null;

      if (req.file) {
        try {
          const resourceType = getResourceType(req.file.mimetype);
          const result = await uploadFileToCloudinary(
            req.file.buffer,
            'lms-superadmin-assignments',
            resourceType === 'raw' ? 'raw' : 'auto'
          );
          
          fileUrl = result.secure_url;
          filePublicId = result.public_id;
          fileName = req.file.originalname;
          fileType = req.file.mimetype;
          fileSize = req.file.size;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading file',
            error: uploadError.message,
          });
        }
      }

      // Create assignment - startDate is automatically set to current date
      const assignment = await SuperAdminAssignment.create({
        title,
        description,
        course,
        dueDate,
        startDate: new Date(), // Automatically set to current date when created
        fileUrl,
        filePublicId,
        fileName,
        fileType,
        fileSize,
        status: status || 'Pending',
        createdBy: req.user._id,
      });

      const populatedAssignment = await SuperAdminAssignment.findById(assignment._id)
        .populate('course', 'name code')
        .populate('createdBy', 'name email');

      res.status(201).json({
        success: true,
        message: 'Assignment created successfully',
        data: populatedAssignment,
      });
    } catch (error) {
      console.error('Create super admin assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during assignment creation',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/super-admin-assignments/admin-available
// @desc    Get super admin assignments available for admin (filtered by imported courses)
// @access  Private (Admin only)
router.get(
  '/admin-available',
  protect,
  authorize('admin'),
  async (req, res) => {
    try {
      // Get all courses imported by this admin
      const importedCourses = await Course.find({
        importedBy: req.user._id,
        superAdminCourseId: { $exists: true, $ne: null }
      }).select('superAdminCourseId');

      // Create a set of imported super admin course IDs for fast lookup
      const importedCourseIds = new Set(
        importedCourses
          .filter(course => course.superAdminCourseId)
          .map(course => course.superAdminCourseId.toString())
      );

      if (importedCourseIds.size === 0) {
        return res.status(200).json({
          success: true,
          count: 0,
          data: [],
        });
      }

      // Get all modules from imported courses
      const courseObjectIds = Array.from(importedCourseIds).map(id => {
        if (mongoose.Types.ObjectId.isValid(id)) {
          return typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id;
        }
        return id;
      });
      const importedSuperAdminCourses = await SuperAdminCourse.find({
        _id: { $in: courseObjectIds }
      }).select('_id name code modules');

      // Collect all module IDs from imported courses
      const moduleIds = new Set();
      importedSuperAdminCourses.forEach(course => {
        if (course.modules && Array.isArray(course.modules)) {
          course.modules.forEach(moduleId => {
            moduleIds.add(moduleId.toString());
          });
        }
      });

      if (moduleIds.size === 0) {
        return res.status(200).json({
          success: true,
          count: 0,
          data: [],
        });
      }

      // Fetch modules that belong to imported courses
      const moduleObjectIds = Array.from(moduleIds).map(id => {
        if (mongoose.Types.ObjectId.isValid(id)) {
          return typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id;
        }
        return id;
      });
      const modules = await Module.find({
        _id: { $in: moduleObjectIds }
      })
        .populate('createdBy', 'name email')
        .sort({ createdAt: -1 });

      // Create a map of moduleId to courses
      const moduleCourseMap = new Map();
      importedSuperAdminCourses.forEach(course => {
        if (course.modules && Array.isArray(course.modules)) {
          course.modules.forEach(moduleId => {
            const moduleIdStr = moduleId.toString();
            if (!moduleCourseMap.has(moduleIdStr)) {
              moduleCourseMap.set(moduleIdStr, []);
            }
            moduleCourseMap.get(moduleIdStr).push({
              _id: course._id,
              name: course.name,
              code: course.code
            });
          });
        }
      });

      // Extract assignments from module children
      const assignments = [];
      
      modules.forEach(module => {
        if (module.children && Array.isArray(module.children)) {
          module.children.forEach((child, index) => {
            // Check if child is an assignment (even if assignmentData is empty/null)
            if (child.type === 'assignment') {
              const assignmentData = child.assignmentData || {};
              
              // Get course(s) for this module
              const moduleIdStr = module._id.toString();
              const courses = moduleCourseMap.get(moduleIdStr) || [];
              const course = courses.length > 0 ? courses[0] : null;
              
              // Transform to match expected format
              const assignment = {
                _id: child.id || `${module._id}_${index}`,
                title: child.title || assignmentData.title || 'Untitled Assignment',
                description: child.description || assignmentData.description || '',
                course: course ? {
                  _id: course._id,
                  name: course.name,
                  code: course.code
                } : null,
                dueDate: assignmentData.dueDate || assignmentData.due_date || null,
                startDate: assignmentData.startDate || assignmentData.start_date || assignmentData.dueDate || assignmentData.due_date || null,
                fileUrl: assignmentData.fileUrl || assignmentData.file_url || null,
                fileName: assignmentData.fileName || assignmentData.file_name || null,
                fileType: assignmentData.fileType || assignmentData.file_type || null,
                fileSize: assignmentData.fileSize || assignmentData.file_size || null,
                status: assignmentData.status || 'Pending',
                createdBy: module.createdBy ? {
                  _id: module.createdBy._id || module.createdBy,
                  name: module.createdBy.name || '',
                  email: module.createdBy.email || ''
                } : null,
                createdAt: assignmentData.createdAt || module.createdAt || new Date(),
                updatedAt: assignmentData.updatedAt || module.updatedAt || new Date(),
                moduleId: module._id,
                childId: child.id,
                moduleTitle: module.title
              };
              
              assignments.push(assignment);
            }
          });
        }
      });

      // Sort by createdAt descending
      assignments.sort((a, b) => {
        const dateA = new Date(a.createdAt);
        const dateB = new Date(b.createdAt);
        return dateB - dateA;
      });

      res.status(200).json({
        success: true,
        count: assignments.length,
        data: assignments,
      });
    } catch (error) {
      console.error('Get admin available super admin assignments error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/super-admin-assignments
// @desc    Get all super admin assignments from modules collection
// @access  Private (Super Admin only)
router.get(
  '/',
  protect,
  authorize('superadmin'),
  async (req, res) => {
    try {
      // Optimized: Fetch modules and courses in parallel, only select needed fields
      const [modules, allCourses] = await Promise.all([
        Module.find()
          .select('_id title children createdAt updatedAt createdBy')
          .populate('createdBy', 'name email')
          .lean(),
        SuperAdminCourse.find()
          .select('_id name code modules')
          .lean()
      ]);

      // Create a map of moduleId to courses for fast lookup
      const moduleCourseMap = new Map();
      allCourses.forEach(course => {
        if (course.modules && Array.isArray(course.modules)) {
          course.modules.forEach(moduleId => {
            const moduleIdStr = moduleId.toString();
            if (!moduleCourseMap.has(moduleIdStr)) {
              moduleCourseMap.set(moduleIdStr, []);
            }
            moduleCourseMap.get(moduleIdStr).push({
              _id: course._id,
              name: course.name,
              code: course.code
            });
          });
        }
      });

      // Extract assignments from module children - optimized single pass
      const assignments = [];
      
      for (const module of modules) {
        if (module.children && Array.isArray(module.children)) {
          for (let index = 0; index < module.children.length; index++) {
            const child = module.children[index];
            if (child.type === 'assignment') {
              const assignmentData = child.assignmentData || {};
              const moduleIdStr = module._id.toString();
              const courses = moduleCourseMap.get(moduleIdStr) || [];
              const course = courses.length > 0 ? courses[0] : null;
              
              // Use module createdAt as fallback for sorting
              const createdAt = assignmentData.createdAt 
                ? new Date(assignmentData.createdAt)
                : (module.createdAt ? new Date(module.createdAt) : new Date());
              
              assignments.push({
                _id: child.id || `${module._id}_${index}`,
                title: child.title || assignmentData.title || 'Untitled Assignment',
                description: child.description || assignmentData.description || '',
                course: course ? {
                  _id: course._id,
                  name: course.name,
                  code: course.code
                } : null,
                dueDate: assignmentData.dueDate || assignmentData.due_date || null,
                startDate: assignmentData.startDate || assignmentData.start_date || assignmentData.dueDate || assignmentData.due_date || null,
                fileUrl: assignmentData.fileUrl || assignmentData.file_url || null,
                fileName: assignmentData.fileName || assignmentData.file_name || null,
                fileType: assignmentData.fileType || assignmentData.file_type || null,
                fileSize: assignmentData.fileSize || assignmentData.file_size || null,
                status: assignmentData.status || 'Pending',
                createdBy: module.createdBy ? {
                  _id: module.createdBy._id || module.createdBy,
                  name: module.createdBy.name || '',
                  email: module.createdBy.email || ''
                } : null,
                createdAt: createdAt,
                updatedAt: assignmentData.updatedAt ? new Date(assignmentData.updatedAt) : (module.updatedAt ? new Date(module.updatedAt) : new Date()),
                moduleId: module._id,
                childId: child.id,
                moduleTitle: module.title
              });
            }
          }
        }
      }

      // Sort by createdAt descending
      assignments.sort((a, b) => b.createdAt - a.createdAt);

      res.status(200).json({
        success: true,
        count: assignments.length,
        data: assignments,
      });
    } catch (error) {
      console.error('Get super admin assignments error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/super-admin-assignments/:id
// @desc    Get single super admin assignment
// @access  Private (Super Admin only)
router.get(
  '/:id',
  protect,
  authorize('superadmin'),
  async (req, res) => {
    try {
      const assignment = await SuperAdminAssignment.findById(req.params.id)
        .populate('course', 'name code')
        .populate('createdBy', 'name email');

      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found',
        });
      }

      res.status(200).json({
        success: true,
        data: assignment,
      });
    } catch (error) {
      console.error('Get super admin assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/super-admin-assignments/:id
// @desc    Update super admin assignment
// @access  Private (Super Admin only)
router.put(
  '/:id',
  protect,
  authorize('superadmin'),
  upload.single('file'),
  [
    body('title')
      .optional()
      .trim()
      .notEmpty()
      .withMessage('Title cannot be empty'),
    body('description')
      .optional()
      .trim()
      .notEmpty()
      .withMessage('Description cannot be empty'),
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

      const assignment = await SuperAdminAssignment.findById(req.params.id);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found',
        });
      }

      // Check if file should be removed
      const shouldRemoveFile = req.body.removeFile === 'true';

      // Upload new file to Cloudinary if provided
      let fileUrl = assignment.fileUrl;
      let filePublicId = assignment.filePublicId;
      let fileName = assignment.fileName;
      let fileType = assignment.fileType;
      let fileSize = assignment.fileSize;

      if (shouldRemoveFile && !req.file) {
        // Delete old file from Cloudinary if exists
        if (assignment.filePublicId) {
          try {
            await deleteFileFromCloudinary(assignment.filePublicId);
          } catch (deleteError) {
            console.error('Error deleting file from Cloudinary:', deleteError);
            // Continue even if deletion fails
          }
        }
        // Clear file fields
        fileUrl = null;
        filePublicId = null;
        fileName = null;
        fileType = null;
        fileSize = null;
      } else if (req.file) {
        // Delete old file from Cloudinary if exists
        if (assignment.filePublicId) {
          try {
            await deleteFileFromCloudinary(assignment.filePublicId);
          } catch (deleteError) {
            console.error('Error deleting old file:', deleteError);
            // Continue even if deletion fails
          }
        }

        try {
          const resourceType = getResourceType(req.file.mimetype);
          const result = await uploadFileToCloudinary(
            req.file.buffer,
            'lms-superadmin-assignments',
            resourceType === 'raw' ? 'raw' : 'auto'
          );
          
          fileUrl = result.secure_url;
          filePublicId = result.public_id;
          fileName = req.file.originalname;
          fileType = req.file.mimetype;
          fileSize = req.file.size;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading file',
            error: uploadError.message,
          });
        }
      }

      // Update assignment
      const updateData = {
        ...req.body,
        fileUrl,
        filePublicId,
        fileName,
        fileType,
        fileSize,
      };

      // Convert date strings to Date objects if provided
      if (req.body.dueDate) {
        updateData.dueDate = new Date(req.body.dueDate);
      }
      // Don't update startDate - keep the original creation date
      delete updateData.startDate;

      const updatedAssignment = await SuperAdminAssignment.findByIdAndUpdate(
        req.params.id,
        updateData,
        { new: true, runValidators: true }
      )
        .populate('course', 'name code')
        .populate('createdBy', 'name email');

      res.status(200).json({
        success: true,
        message: 'Assignment updated successfully',
        data: updatedAssignment,
      });
    } catch (error) {
      console.error('Update super admin assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during assignment update',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/super-admin-assignments/:id
// @desc    Delete super admin assignment
// @access  Private (Super Admin only)
router.delete(
  '/:id',
  protect,
  authorize('superadmin'),
  async (req, res) => {
    try {
      const assignment = await SuperAdminAssignment.findById(req.params.id);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found',
        });
      }

      // Delete file from Cloudinary if exists
      if (assignment.filePublicId) {
        try {
          await deleteFileFromCloudinary(assignment.filePublicId);
        } catch (deleteError) {
          console.error('Error deleting file from Cloudinary:', deleteError);
          // Continue even if deletion fails
        }
      }

      await SuperAdminAssignment.findByIdAndDelete(req.params.id);

      res.status(200).json({
        success: true,
        message: 'Assignment deleted successfully',
      });
    } catch (error) {
      console.error('Delete super admin assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

module.exports = router;

