import { seedPassword } from './seed-password.js';
import mongoose from 'mongoose';
import User from '../models/User.js';
import dotenv from 'dotenv';
dotenv.config({ path: './config.env' });

const assignSupervisors = async () => {
  try {
    // Connect to MongoDB
    await mongoose.connect(process.env.MONGODB_URI, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    console.log('✅ Connected to MongoDB');

    // Find all managers
    const managers = await User.find({ 
      roles: 'manager',
      isActive: true 
    });
    
    console.log(`Found ${managers.length} managers`);

    // Find all employees
    const employees = await User.find({ 
      roles: 'employee',
      isActive: true 
    });
    
    console.log(`Found ${employees.length} employees`);

    if (managers.length === 0) {
      console.log('⚠️  No managers found. Creating a test manager...');
      
      // Create a test manager
      const manager = new User({
        name: 'Test Manager',
        email: 'manager@company.com',
        password: seedPassword(),
        role: 'manager',
        supervisorLevel: 1,
        department: 'IT',
        createdBy: employees[0]?._id || '000000000000000000000000'
      });
      
      await manager.save();
      console.log('✅ Created test manager');
    }

    if (employees.length === 0) {
      console.log('⚠️  No employees found. Creating a test employee...');
      
      // Create a test employee
      const employee = new User({
        name: 'Test Employee',
        email: 'employee@company.com',
        password: seedPassword(),
        role: 'employee',
        department: 'IT',
        createdBy: managers[0]?._id || '000000000000000000000000'
      });
      
      await employee.save();
      console.log('✅ Created test employee');
    }

    // Get updated lists
    const updatedSupervisors = await User.find({ 
      roles: 'manager',
      isActive: true 
    });
    
    const updatedEmployees = await User.find({ 
      roles: 'employee',
      isActive: true 
    });

    // Assign managers to employees
    for (let i = 0; i < updatedEmployees.length; i++) {
      const employee = updatedEmployees[i];
      const manager = updatedSupervisors[i % updatedSupervisors.length];
      
      if (manager) {
        employee.assignedSupervisor1 = manager._id;
        await employee.save();
        console.log(`✅ Assigned ${manager.name} to ${employee.name}`);
      }
    }

    console.log('🎉 Manager assignment completed successfully');
    process.exit(0);
  } catch (error) {
    console.error('❌ Assignment error:', error);
    process.exit(1);
  }
};

assignSupervisors();
