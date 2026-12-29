import { ROLES } from "../lib/roles.js";
import express from "express";
const router = express.Router();
import rateLimit from "express-rate-limit";
import {
  getUsers,
  getUserById,
  createUser,
  updateUser,
  deactivateUser,
  activateUser,
  deleteUser,
  resetPassword,
  getSupervisors,
  getEmployeeNames,
} from "../controllers/userController.js";
import { auth } from "../middleware/auth.js";
import { requireAdmin, requireHR, canAccessUser } from "../middleware/rbac.js";
import { body } from "express-validator";
import { validateId } from "../middleware/validation.js";

// Rate limiter for user creation - DISABLED FOR NOW
// const createUserLimiter = rateLimit({
//   windowMs: 60 * 1000, // 1 minute
//   max: 5, // limit each IP to 5 user creation requests per minute
//   message: {
//     error: 'Too many user creation requests',
//     message: 'Please wait a moment before creating another user.'
//   },
//   standardHeaders: true,
//   legacyHeaders: false,
// });

// Validation rules
const userValidation = [
  body("name")
    .trim()
    .isLength({ min: 2 })
    .withMessage("Name must be at least 2 characters"),
  body("email")
    .isEmail()
    .normalizeEmail()
    .withMessage("Valid email is required"),
  body("role")
    .optional()
    .isIn(ROLES)
    .withMessage("Valid role is required"),
  body("roles")
    .optional()
    .isArray({ min: 1 })
    .withMessage("Roles must be a list with at least one role")
    .bail()
    .custom(list => list.every(role => ROLES.includes(role)))
    .withMessage("Valid roles are required"),
  body("supervisorLevel")
    .optional()
    .isInt({ min: 1, max: 2 })
    .withMessage("Manager level must be 1 or 2"),
  body("department")
    .optional()
    .trim()
    .isLength({ min: 1 })
    .withMessage("Department must not be empty"),
];

// Same minimum as self-service change and reset password
const passwordValidation = [
  body("password")
    .isString()
    .isLength({ min: 8 })
    .withMessage("Password must be at least 8 characters"),
];

/**
 * @swagger
 * /users:
 *   get:
 *     tags: [User Management]
 *     summary: Get all users
 *     description: Retrieve all users with optional filters (HR or Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: role
 *         schema:
 *           type: string
 *           enum: [employee, manager, hr, finance_manager, admin]
 *         description: Filter by user role
 *       - in: query
 *         name: isActive
 *         schema:
 *           type: boolean
 *         description: Filter by active status
 *       - in: query
 *         name: department
 *         schema:
 *           type: string
 *         description: Filter by department
 *     responses:
 *       200:
 *         description: Users retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 users:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/User'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Admin access required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.get("/", auth, requireHR, getUsers);

/**
 * @swagger
 * /users/managers:
 *   get:
 *     tags: [User Management]
 *     summary: Get managers list
 *     description: Get list of users with manager role for assignment (HR or Admin)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Managers retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 managers:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/User'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Admin access required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.get("/managers", auth, requireHR, getSupervisors);

/**
 * @swagger
 * /users/employee-names:
 *   get:
 *     tags: [User Management]
 *     summary: Get employee names for filtering
 *     description: Retrieve a list of unique employee names for filtering purposes
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Employee names retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 employeeNames:
 *                   type: array
 *                   items:
 *                     type: string
 *                     example: "John Doe"
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Admin access required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.get('/employee-names', auth, getEmployeeNames);

/**
 * @swagger
 * /users/{id}:
 *   get:
 *     tags: [User Management]
 *     summary: Get user by ID
 *     description: Retrieve a specific user's details
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *         example: "507f1f77bcf86cd799439011"
 *     responses:
 *       200:
 *         description: User retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 user:
 *                   $ref: '#/components/schemas/User'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Access denied
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       404:
 *         description: User not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.get("/:id", auth, validateId, canAccessUser, getUserById);

/**
 * @swagger
 * /users:
 *   post:
 *     tags: [User Management]
 *     summary: Create new user
 *     description: Create a new user account (HR or Admin)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RegisterRequest'
 *     responses:
 *       201:
 *         description: User created successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "User created successfully"
 *                 user:
 *                   $ref: '#/components/schemas/User'
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ValidationError'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Admin access required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.post("/", auth, requireHR, userValidation, passwordValidation, createUser);

/**
 * @swagger
 * /users/{id}:
 *   patch:
 *     tags: [User Management]
 *     summary: Update user
 *     description: Update user information
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *         example: "507f1f77bcf86cd799439011"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               firstName:
 *                 type: string
 *                 example: "John"
 *               lastName:
 *                 type: string
 *                 example: "Doe"
 *               name:
 *                 type: string
 *                 example: "John Doe"
 *               email:
 *                 type: string
 *                 format: email
 *                 example: "john.doe@company.com"
 *               role:
 *                 type: string
 *                 enum: [employee, manager, hr, finance_manager, admin]
 *                 example: "employee"
 *               department:
 *                 type: string
 *                 example: "Engineering"
 *     responses:
 *       200:
 *         description: User updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "User updated successfully"
 *                 user:
 *                   $ref: '#/components/schemas/User'
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ValidationError'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Access denied
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       404:
 *         description: User not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.patch("/:id", auth, requireHR, validateId, userValidation, updateUser);

/**
 * @swagger
 * /users/{id}/deactivate:
 *   patch:
 *     tags: [User Management]
 *     summary: Deactivate user
 *     description: Deactivate a user account (HR or Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *         example: "507f1f77bcf86cd799439011"
 *     responses:
 *       200:
 *         description: User deactivated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "User deactivated successfully"
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Admin access required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       404:
 *         description: User not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.patch("/:id/deactivate", auth, requireHR, validateId, deactivateUser);

// HR and admin can let a deactivated person sign in again (BRD FR-92). Their past entries and leave never went away.
router.patch("/:id/activate", auth, requireHR, validateId, activateUser);

/**
 * @swagger
 * /users/{id}/activate:
 *   patch:
 *     tags: [User Management]
 *     summary: Activate user
 *     description: Let a deactivated person sign in again (Admin only). Their past records never went away.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: User activated successfully
 *       400:
 *         description: You cannot activate your own account
 *       403:
 *         description: Forbidden - Admin access required
 *       404:
 *         description: User not found
 */
router.patch("/:id/activate", auth, requireAdmin, validateId, activateUser);

/**
 * @swagger
 * /users/{id}/reset-password:
 *   patch:
 *     tags: [User Management]
 *     summary: Reset user password
 *     description: Reset a user's password (Admin only)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *         example: "507f1f77bcf86cd799439011"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [newPassword]
 *             properties:
 *               newPassword:
 *                 type: string
 *                 minLength: 8
 *                 description: New password for the user
 *                 example: "newpassword123"
 *     responses:
 *       200:
 *         description: Password reset successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Password reset successfully"
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ValidationError'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       403:
 *         description: Forbidden - Admin access required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       404:
 *         description: User not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.patch(
  "/:id/reset-password",
  auth,
  requireAdmin,
  validateId,
  passwordValidation,
  resetPassword
);

/**
 * @swagger
 * /users/{id}:
 *   delete:
 *     tags: [User Management]
 *     summary: Delete user permanently
 *     description: Permanently delete a user account. Fails if user has claims or leaves. (Admin only)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *     responses:
 *       200:
 *         description: User deleted successfully
 *       400:
 *         description: Cannot delete user due to existing records
 *       404:
 *         description: User not found
 */
router.delete("/:id", auth, requireAdmin, validateId, deleteUser);

export default router;

