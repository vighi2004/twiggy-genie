import dotenv from 'dotenv';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Cart from '../src/models/Cart.js';
import Confirmation from '../src/models/Confirmation.js';
import Order from '../src/models/Order.js';

dotenv.config({ quiet: true });

const ids = [...new Set(process.argv.slice(2))];
if (!ids.length) {
  console.log('CLEANUP: no test-owned user IDs were supplied.');
  process.exit(0);
}
if (ids.some((id) => !mongoose.isValidObjectId(id))) throw new Error('Refusing cleanup: invalid user ID supplied.');

try {
  await mongoose.connect(process.env.MONGODB_URI);
  const users = await User.find({ _id: { $in: ids } }).select('_id email accountType').lean();
  if (users.length !== ids.length || users.some((user) => user.accountType !== 'eval' || !/^eval-[0-9a-f-]+@twiggy\.invalid$/i.test(user.email))) {
    throw new Error('Refusing cleanup: every supplied ID must identify an evaluation user created by this test.');
  }
  const userIds = users.map((user) => user._id);
  const orders = await Order.deleteMany({ userId: { $in: userIds } });
  const carts = await Cart.deleteMany({ userId: { $in: userIds } });
  const confirmations = await Confirmation.deleteMany({ userId: { $in: userIds } });
  const accounts = await User.deleteMany({ _id: { $in: userIds }, accountType: 'eval' });
  if (accounts.deletedCount !== users.length) throw new Error('Cleanup removed fewer users than validated.');
  console.log(`CLEANUP: removed ${accounts.deletedCount} test-created eval users, ${orders.deletedCount} orders, ${carts.deletedCount} carts, ${confirmations.deletedCount} confirmations.`);
} finally {
  await mongoose.disconnect();
}
