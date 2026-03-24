const express = require('express');
const router = express.Router();
const Question = require('../models/Question');
const { protect } = require('../middleware/auth');

// @route   POST /api/questions
// @desc    Create a new question (Learner only)
// @access  Private (Learner)
router.post('/', protect, async (req, res) => {
  try {
    const { question, moduleId, pharmacyId } = req.body;

    // Validation
    if (!question || !moduleId || !pharmacyId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide question, moduleId, and pharmacyId',
      });
    }

    // Only learners can ask questions
    if (req.user.role !== 'learner') {
      return res.status(403).json({
        success: false,
        message: 'Only learners can ask questions',
      });
    }

    const newQuestion = new Question({
      question,
      moduleId,
      pharmacyId,
      askedBy: req.user.id,
      status: 'open',
    });

    await newQuestion.save();
    
    // Populate askedBy for response
    await newQuestion.populate('askedBy', 'firstName lastName email');

    res.status(201).json({
      success: true,
      message: 'Question posted successfully',
      data: newQuestion,
    });
  } catch (error) {
    console.error('Error creating question:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/questions/module/:moduleId
// @desc    Get all questions for a specific module and pharmacy
// @access  Private
router.get('/module/:moduleId', protect, async (req, res) => {
  try {
    const { moduleId } = req.params;
    const { pharmacyId } = req.query;

    if (!pharmacyId) {
      return res.status(400).json({
        success: false,
        message: 'Pharmacy ID is required',
      });
    }

    const questions = await Question.find({
      moduleId,
      pharmacyId,
    })
      .populate('askedBy', 'firstName lastName email')
      .populate('replies.repliedBy', 'firstName lastName email role')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: questions.length,
      data: questions,
    });
  } catch (error) {
    console.error('Error fetching questions:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/questions/:id
// @desc    Update a question (Owner only)
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const { question } = req.body;

    if (!question || !question.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Question content is required',
      });
    }

    const questionDoc = await Question.findById(id);

    if (!questionDoc) {
      return res.status(404).json({
        success: false,
        message: 'Question not found',
      });
    }

    // Check if user owns the question
    const isOwner = questionDoc.askedBy.toString() === req.user.id;

    if (!isOwner) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this question',
      });
    }

    questionDoc.question = question.trim();
    await questionDoc.save();

    // Populate for response
    await questionDoc.populate('askedBy', 'firstName lastName email');
    await questionDoc.populate('replies.repliedBy', 'firstName lastName email role');

    res.status(200).json({
      success: true,
      message: 'Question updated successfully',
      data: questionDoc,
    });
  } catch (error) {
    console.error('Error updating question:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   POST /api/questions/:id/reply
// @desc    Add a reply to a question (Instructor only)
// @access  Private (Instructor/Admin)
router.post('/:id/reply', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const { content } = req.body;

    // Validation
    if (!content || !content.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Reply content is required',
      });
    }

    // Only instructors and admins can reply
    if (req.user.role !== 'instructor' && req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Only instructors and admins can reply to questions',
      });
    }

    const question = await Question.findById(id);

    if (!question) {
      return res.status(404).json({
        success: false,
        message: 'Question not found',
      });
    }

    // Add reply
    question.replies.push({
      content: content.trim(),
      repliedBy: req.user.id,
      isInstructor: req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin',
    });

    // Mark as resolved if instructor replies
    if (req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin') {
      question.isResolved = true;
      question.status = 'resolved';
    }

    await question.save();

    // Populate for response
    await question.populate('askedBy', 'firstName lastName email');
    await question.populate('replies.repliedBy', 'firstName lastName email role');

    res.status(201).json({
      success: true,
      message: 'Reply added successfully',
      data: question,
    });
  } catch (error) {
    console.error('Error adding reply:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/questions/:id/reply/:replyId
// @desc    Update a reply (Instructor/Admin/Owner)
// @access  Private
router.put('/:id/reply/:replyId', protect, async (req, res) => {
  try {
    const { id, replyId } = req.params;
    const { content } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Reply content is required',
      });
    }

    const question = await Question.findById(id);

    if (!question) {
      return res.status(404).json({
        success: false,
        message: 'Question not found',
      });
    }

    const reply = question.replies.id(replyId);

    if (!reply) {
      return res.status(404).json({
        success: false,
        message: 'Reply not found',
      });
    }

    // Check if user owns the reply or is an instructor/admin
    const isOwner = reply.repliedBy.toString() === req.user.id;
    const isAuthorized = req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin';

    if (!isOwner && !isAuthorized) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this reply',
      });
    }

    reply.content = content.trim();
    await question.save();

    // Populate for response
    await question.populate('askedBy', 'firstName lastName email');
    await question.populate('replies.repliedBy', 'firstName lastName email role');

    res.status(200).json({
      success: true,
      message: 'Reply updated successfully',
      data: question,
    });
  } catch (error) {
    console.error('Error updating reply:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   DELETE /api/questions/:id/reply/:replyId
// @desc    Delete a reply (Instructor/Admin/Owner)
// @access  Private
router.delete('/:id/reply/:replyId', protect, async (req, res) => {
  try {
    const { id, replyId } = req.params;

    const question = await Question.findById(id);

    if (!question) {
      return res.status(404).json({
        success: false,
        message: 'Question not found',
      });
    }

    const reply = question.replies.id(replyId);

    if (!reply) {
      return res.status(404).json({
        success: false,
        message: 'Reply not found',
      });
    }

    // Check if user owns the reply or is an instructor/admin
    const isOwner = reply.repliedBy.toString() === req.user.id;
    const isAuthorized = req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin';

    if (!isOwner && !isAuthorized) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this reply',
      });
    }

    question.replies.pull(replyId);
    await question.save();

    res.status(200).json({
      success: true,
      message: 'Reply deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting reply:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   DELETE /api/questions/:id
// @desc    Delete a question (Owner or Admin)
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const question = await Question.findById(req.params.id);

    if (!question) {
      return res.status(404).json({
        success: false,
        message: 'Question not found',
      });
    }

    // Check if user owns the question or is an admin
    const isOwner = question.askedBy.toString() === req.user.id;
    const isAuthorized = req.user.role === 'admin' || req.user.role === 'superadmin';

    if (!isOwner && !isAuthorized) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this question',
      });
    }

    await Question.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Question deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting question:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

module.exports = router;

