const express = require('express');
const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');
const { protect } = require('../middleware/auth');
const CertificateTemplate = require('../models/CertificateTemplate');
const Course = require('../models/Course');
const User = require('../models/User');
const CourseEnrollment = require('../models/CourseEnrollment');
const CourseCompletion = require('../models/CourseCompletion');
const https = require('https');
const http = require('http');

const router = express.Router();

// Helper function to download PDF from URL
const downloadPDFFromUrl = (url) => {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : http;
    
    const request = protocol.get(url, (response) => {
      // Handle redirects
      if (response.statusCode === 301 || response.statusCode === 302 || response.statusCode === 307 || response.statusCode === 308) {
        const redirectUrl = response.headers.location;
        if (!redirectUrl) {
          reject(new Error('Redirect location not found'));
          return;
        }
        // Recursively follow redirect
        return downloadPDFFromUrl(redirectUrl).then(resolve).catch(reject);
      }

      if (response.statusCode !== 200) {
        reject(new Error(`Failed to download PDF: ${response.statusCode}`));
        return;
      }

      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const buffer = Buffer.concat(chunks);
        // Verify it's actually a PDF by checking the header
        if (buffer.length < 4 || buffer.toString('ascii', 0, 4) !== '%PDF') {
          reject(new Error('Downloaded file is not a valid PDF'));
          return;
        }
        resolve(buffer);
      });
      response.on('error', reject);
    });
    
    request.on('error', reject);
    request.setTimeout(30000, () => {
      request.destroy();
      reject(new Error('Request timeout'));
    });
  });
};

// @route   GET /api/certificates/download/:courseId
// @desc    Download certificate PDF for completed course
// @access  Private (Learner)
router.get('/download/:courseId', protect, async (req, res) => {
  try {
    const { courseId } = req.params;
    const userId = req.user.id || req.user._id;

    // Validate courseId
    if (!courseId || !require('mongoose').Types.ObjectId.isValid(courseId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid course ID',
      });
    }

    // Step 1: Verify user is enrolled and course has certificate enabled
    const enrollment = await CourseEnrollment.findOne({
      user: userId,
      course: courseId,
      status: 'active',
    });

    if (!enrollment) {
      return res.status(404).json({
        success: false,
        message: 'Course enrollment not found',
      });
    }

    // Step 2: Get course details
    const course = await Course.findById(courseId).select('name code description certificate modules');

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    if (!course.certificate) {
      return res.status(400).json({
        success: false,
        message: 'Certificate is not enabled for this course',
      });
    }

    // Step 3: Calculate progress to verify completion (100%)
    let progress = 0;
    let totalItems = 0;
    let completedItems = 0;

    if (course.modules && course.modules.length > 0) {
      const itemIds = [];
      course.modules.forEach((module) => {
        if (module.videos && module.videos.length > 0) {
          module.videos.forEach((video) => {
            if (video._id) {
              totalItems++;
              itemIds.push(video._id.toString());
            }
          });
        }
        if (module.pdfs && module.pdfs.length > 0) {
          module.pdfs.forEach((pdf) => {
            if (pdf._id) {
              totalItems++;
              itemIds.push(pdf._id.toString());
            }
          });
        }
        if (module.lessons && module.lessons.length > 0) {
          module.lessons.forEach((lesson) => {
            if (lesson._id) {
              totalItems++;
              itemIds.push(lesson._id.toString());
            }
          });
        }
        if (module.quizzes && module.quizzes.length > 0) {
          module.quizzes.forEach((quiz) => {
            if (quiz._id) {
              totalItems++;
              itemIds.push(quiz._id.toString());
            }
          });
        }
        if (module.assignments && module.assignments.length > 0) {
          module.assignments.forEach((assignment) => {
            if (assignment._id) {
              totalItems++;
              itemIds.push(assignment._id.toString());
            }
          });
        }
        if (module.externalUrls && module.externalUrls.length > 0) {
          module.externalUrls.forEach((externalUrl) => {
            if (externalUrl._id) {
              totalItems++;
              itemIds.push(externalUrl._id.toString());
            }
          });
        }
      });

      if (totalItems > 0) {
        const completedItemsData = await CourseCompletion.find({
          learnerId: userId,
          courseId: course._id,
        }).select('itemId').lean();

        const completedItemIds = new Set(
          completedItemsData.map((completion) => {
            if (completion.itemId) {
              return completion.itemId.toString();
            }
            return null;
          }).filter(Boolean)
        );

        itemIds.forEach((itemId) => {
          if (completedItemIds.has(itemId)) {
            completedItems++;
          }
        });

        progress = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;
        progress = Math.min(100, Math.max(0, progress));
      }
    }

    // Step 4: Verify course is 100% complete
    if (progress !== 100) {
      return res.status(400).json({
        success: false,
        message: 'Course must be 100% complete to download certificate',
        progress: progress,
      });
    }

    // Step 5: Get global certificate template
    const template = await CertificateTemplate.findOne().sort({ uploadedAt: -1 });

    if (!template || !template.templateUrl) {
      return res.status(404).json({
        success: false,
        message: 'Certificate template not found. Please contact administrator.',
      });
    }

    // Step 6: Get user details
    const user = await User.findById(userId).select('firstName lastName email');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Step 7: Download template PDF
    let templatePdfBytes;
    try {
      console.log('Downloading template from:', template.templateUrl);
      templatePdfBytes = await downloadPDFFromUrl(template.templateUrl);
      console.log('Template downloaded, size:', templatePdfBytes.length, 'bytes');
      
      if (!templatePdfBytes || templatePdfBytes.length === 0) {
        throw new Error('Downloaded template is empty');
      }
    } catch (error) {
      console.error('Error downloading template PDF:', error);
      return res.status(500).json({
        success: false,
        message: 'Error downloading certificate template',
        error: error.message,
      });
    }

    // Step 8: Load template PDF directly (DO NOT create new document)
    let pdfDoc;
    try {
      pdfDoc = await PDFDocument.load(templatePdfBytes);
      console.log('Template PDF loaded successfully');
    } catch (error) {
      console.error('Error loading template PDF:', error);
      return res.status(500).json({
        success: false,
        message: 'Error loading certificate template. The template file may be corrupted.',
        error: error.message,
      });
    }

    // Step 9: Get first page of template
    const pages = pdfDoc.getPages();
    if (pages.length === 0) {
      return res.status(500).json({
        success: false,
        message: 'Certificate template has no pages',
      });
    }
    
    const page = pages[0];
    const { width, height } = page.getSize();
    console.log('Template page size:', width, 'x', height, 'points');

    // Step 10: Prepare certificate data
    const learnerName = `${user.firstName} ${user.lastName || ''}`.trim();
    const courseName = course.name;
    const courseCode = course.code || '';
    const completionDate = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    // Step 11: Embed fonts
    const helveticaFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const helveticaBoldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    // Step 12: Overlay dynamic text fields at fixed positions
    // Note: This will cover/replace any placeholder text like {{learner name}} or {{COURSE NAME}} in the template
    try {
      // Helper function to calculate text width for centering
      const getTextWidth = (text, size, font) => {
        try {
          return font.widthOfTextAtSize(text, size);
        } catch {
          return text.length * size * 0.6;
        }
      };

      // Helper function to center text horizontally
      const centerX = (text, size, font) => {
        const textWidth = getTextWidth(text, size, font);
        return (width - textWidth) / 2;
      };

      // 1. Learner Name: Y = 520, HelveticaBold, Size 28, Center aligned
      // This will cover any placeholder text like {{learner name}} or {{Saad Khan}}
      const nameX = centerX(learnerName, 28, helveticaBoldFont);
      page.drawText(learnerName, {
        x: nameX,
        y: 520,
        size: 28,
        font: helveticaBoldFont,
        color: rgb(0, 0, 0),
      });
      console.log(`Learner name "${learnerName}" added at (${nameX.toFixed(2)}, 520) - replacing placeholder`);

      // 2. Course Name: Y = 440, Helvetica, Size 20, Center aligned
      // This will cover any placeholder text like {{COURSE NAME}} or {{course name}}
      const courseText = courseCode ? `${courseName} (${courseCode})` : courseName;
      const courseX = centerX(courseText, 20, helveticaFont);
      page.drawText(courseText, {
        x: courseX,
        y: 440,
        size: 20,
        font: helveticaFont,
        color: rgb(0, 0, 0),
      });
      console.log(`Course "${courseText}" added at (${courseX.toFixed(2)}, 440) - replacing placeholder`);

      // 3. Date: X = 120, Y = 210, Helvetica, Size 14
      // This will cover any placeholder text for date
      page.drawText(completionDate, {
        x: 120,
        y: 210,
        size: 14,
        font: helveticaFont,
        color: rgb(0, 0, 0),
      });
      console.log(`Date "${completionDate}" added at (120, 210) - replacing placeholder`);

    } catch (textError) {
      console.error('Error overlaying text on certificate:', textError);
      return res.status(500).json({
        success: false,
        message: 'Error adding text to certificate',
        error: textError.message,
      });
    }

    // Step 9: Generate PDF bytes
    let pdfBytes;
    try {
      pdfBytes = await pdfDoc.save();
      console.log('PDF generated successfully, size:', pdfBytes.length, 'bytes');
      
      if (!pdfBytes || pdfBytes.length === 0) {
        throw new Error('Generated PDF is empty');
      }
    } catch (error) {
      console.error('Error generating PDF:', error);
      return res.status(500).json({
        success: false,
        message: 'Error generating certificate PDF',
        error: error.message,
      });
    }

    // Step 10: Send PDF as response
    const fileName = `Certificate_${course.code}_${learnerName.replace(/\s+/g, '_')}.pdf`;

    // Ensure we send as Buffer
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"`);
    res.setHeader('Content-Length', pdfBytes.length);
    res.setHeader('Cache-Control', 'no-cache');

    // Send the PDF buffer
    res.send(Buffer.from(pdfBytes));
  } catch (error) {
    console.error('Certificate download error:', error);
    res.status(500).json({
      success: false,
      message: 'Error generating certificate',
      error: error.message,
    });
  }
});

module.exports = router;

  