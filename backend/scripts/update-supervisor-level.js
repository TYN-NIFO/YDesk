import mongoose from 'mongoose';
import User from '../models/User.js';
import dotenv from 'dotenv';
dotenv.config({ path: './config.env' });

const updateSupervisorLevel = async () => {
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

    // Update manager levels
    for (const manager of managers) {
      if (!manager.supervisorLevel) {
        manager.supervisorLevel = 1; // Default to level 1
        await manager.save();
        console.log(`✅ Updated ${manager.name} to manager level 1`);
      } else {
        console.log(`ℹ️  ${manager.name} already has manager level ${manager.supervisorLevel}`);
      }
    }

    console.log('🎉 Manager level update completed successfully');
    process.exit(0);
  } catch (error) {
    console.error('❌ Update error:', error);
    process.exit(1);
  }
};

updateSupervisorLevel();
