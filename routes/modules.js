const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Module = require('../models/Module');
const { body, validationResult } = require('express-validator');

// @route   GET /api/modules
// @desc    Get all modules for current user (or all published modules for superadmin)
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const { status } = req.query;
    const query = {};

    // Super admin can see all modules, regular users see only their own
    if (req.user.role !== 'superadmin') {
      query.createdBy = req.user.id;
    }

    if (status) {
      query.status = status;
    }

    // Use lean() for faster queries and remove populate for list view (not needed)
    const modules = await Module.find(query)
      .select('id title description order expanded children status createdAt updatedAt createdBy')
      .lean()
      .sort({ order: 1 });

    res.status(200).json({
      success: true,
      count: modules.length,
      data: modules,
    });
  } catch (error) {
    console.error('Error fetching modules:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching modules',
      error: error.message,
    });
  }
});

// @route   GET /api/modules/:id
// @desc    Get a single module by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const module = await Module.findOne({ id: req.params.id, createdBy: req.user.id })
      .populate('children.videoId', 'title videoUrl thumbnail')
      .populate('children.documentId', 'title fileUrl fileType');

    if (!module) {
      return res.status(404).json({
        success: false,
        message: 'Module not found',
      });
    }

    res.status(200).json({
      success: true,
      data: module,
    });
  } catch (error) {
    console.error('Error fetching module:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching module',
      error: error.message,
    });
  }
});

// @route   POST /api/modules
// @desc    Create a new module
// @access  Private
router.post(
  '/',
  protect,
  [
    body('title').trim().notEmpty().withMessage('Title is required'),
    body('id').notEmpty().withMessage('Module ID is required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { id, title, description, order, expanded, children, status } = req.body;

      // Check if module with this ID already exists
      const existingModule = await Module.findOne({ id, createdBy: req.user.id });
      if (existingModule) {
        return res.status(400).json({
          success: false,
          message: 'Module with this ID already exists',
        });
      }

      const moduleData = {
        id,
        title,
        description: description || '',
        order: order || 0,
        expanded: expanded || false,
        children: children || [],
        createdBy: req.user.id,
        status: status || 'draft',
      };

      const module = new Module(moduleData);
      await module.save();

      res.status(201).json({
        success: true,
        message: 'Module created successfully',
        data: module,
      });
    } catch (error) {
      console.error('Error creating module:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating module',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/modules/:id
// @desc    Update a module
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const module = await Module.findOne({ id: req.params.id, createdBy: req.user.id });

    if (!module) {
      return res.status(404).json({
        success: false,
        message: 'Module not found',
      });
    }

    const { title, description, order, expanded, children, status } = req.body;

    if (title !== undefined) module.title = title;
    if (description !== undefined) module.description = description;
    if (order !== undefined) module.order = order;
    if (expanded !== undefined) module.expanded = expanded;
    if (children !== undefined) module.children = children;
    if (status !== undefined) module.status = status;
    
    module.updatedBy = req.user.id;
    await module.save();

    const updatedModule = await Module.findOne({ id: req.params.id })
      .populate('children.videoId', 'title videoUrl thumbnail')
      .populate('children.documentId', 'title fileUrl fileType');

    res.status(200).json({
      success: true,
      message: 'Module updated successfully',
      data: updatedModule,
    });
  } catch (error) {
    console.error('Error updating module:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating module',
      error: error.message,
    });
  }
});

// @route   DELETE /api/modules/:id
// @desc    Delete a module
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const module = await Module.findOne({ id: req.params.id, createdBy: req.user.id });

    if (!module) {
      return res.status(404).json({
        success: false,
        message: 'Module not found',
      });
    }

    await Module.deleteOne({ id: req.params.id, createdBy: req.user.id });

    res.status(200).json({
      success: true,
      message: 'Module deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting module:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting module',
      error: error.message,
    });
  }
});

// @route   PUT /api/modules/:id/children
// @desc    Update children of a module
// @access  Private
router.put('/:id/children', protect, async (req, res) => {
  try {
    const { children } = req.body;

    if (!Array.isArray(children)) {
      return res.status(400).json({
        success: false,
        message: 'Children must be an array',
      });
    }

    const module = await Module.findOne({ id: req.params.id, createdBy: req.user.id });

    if (!module) {
      return res.status(404).json({
        success: false,
        message: 'Module not found',
      });
    }

    module.children = children;
    module.updatedBy = req.user.id;
    await module.save();

    const updatedModule = await Module.findOne({ id: req.params.id })
      .populate('children.videoId', 'title videoUrl thumbnail')
      .populate('children.documentId', 'title fileUrl fileType');

    res.status(200).json({
      success: true,
      message: 'Module children updated successfully',
      data: updatedModule,
    });
  } catch (error) {
    console.error('Error updating module children:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating module children',
      error: error.message,
    });
  }
});

module.exports = router;

