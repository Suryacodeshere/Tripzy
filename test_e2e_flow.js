import { io } from './frontend/node_modules/socket.io-client/build/esm/index.js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

function readRazorpaySecret() {
  if (process.env.RAZORPAY_KEY_SECRET) return process.env.RAZORPAY_KEY_SECRET.trim();
  try {
    const envText = fs.readFileSync(path.join(process.cwd(), 'backend', '.env'), 'utf8');
    const match = envText.match(/^RAZORPAY_KEY_SECRET=(.*)$/m);
    return match ? match[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch {
    return '';
  }
}

const BACKEND_URL = 'http://localhost:5000';

let failures = 0;
const log = (step, msg, success = true) => {
  const icon = success ? '✅' : '❌';
  if (!success) failures++;
  console.log(`[${step}] ${icon} ${msg}`);
};

// Resolve with the first matching socket event, or null after a timeout
function waitForEvent(socket, event, predicate = () => true, ms = 5000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve(null);
    }, ms);
    function handler(data) {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(data);
    }
    socket.on(event, handler);
  });
}

async function postJson(endpoint, data, token = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BACKEND_URL}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(data)
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

async function patchJson(endpoint, data, token = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BACKEND_URL}${endpoint}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(data)
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

async function getJson(endpoint, token = null) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BACKEND_URL}${endpoint}`, {
    method: 'GET',
    headers
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

async function runEndToEndTest() {
  console.log('====================================================');
  console.log('🚀 STARTING TRIPZY COMPREHENSIVE END-TO-END FLOW TEST');
  console.log('====================================================\n');

  // STEP 1: AUTHENTICATION
  console.log('--- STEP 1: AUTHENTICATION (PASSENGER & DRIVER) ---');
  // Passenger Login / Register
  let passAuth = await postJson('/api/auth/login', {
    email: 'passenger@tripzy.com',
    password: 'password123'
  });

  if (!passAuth.ok) {
    // Register if doesn't exist
    passAuth = await postJson('/api/auth/register', {
      name: 'Amit Verma',
      email: `test_pass_${Date.now()}@tripzy.com`,
      password: 'password123',
      phone: '9876543210',
      role: 'passenger'
    });
  }

  if (!passAuth.ok || !passAuth.data.token) {
    log('AUTH', `Failed passenger login: ${JSON.stringify(passAuth.data)}`, false);
    process.exit(1);
  }
  const passengerToken = passAuth.data.token;
  const passengerUser = passAuth.data.user;
  log('AUTH', `Passenger Authenticated: ${passengerUser.name} (${passengerUser.email})`);

  // Driver Login / Register
  let driverAuth = await postJson('/api/auth/login', {
    email: 'driver@tripzy.com',
    password: 'password123'
  });

  if (!driverAuth.ok) {
    driverAuth = await postJson('/api/auth/register', {
      name: 'Rajesh Kumar (Captain)',
      email: `test_driver_${Date.now()}@tripzy.com`,
      password: 'password123',
      phone: '9876543211',
      role: 'driver',
      vehicleName: 'Honda Activa 6G',
      vehicleNumber: 'KA-01-EQ-9988'
    });
  }

  if (!driverAuth.ok || !driverAuth.data.token) {
    log('AUTH', `Failed driver login: ${JSON.stringify(driverAuth.data)}`, false);
    process.exit(1);
  }
  const driverToken = driverAuth.data.token;
  const driverUser = driverAuth.data.user;
  log('AUTH', `Driver Authenticated: ${driverUser.name} (${driverUser.email})`);

  // STEP 2: WEBSOCKET CONNECTIONS
  console.log('\n--- STEP 2: REAL-TIME WEBSOCKET MESH SETUP ---');
  const passSocket = io(BACKEND_URL, {
    auth: { token: passengerToken },
    transports: ['websocket']
  });

  const driverSocket = io(BACKEND_URL, {
    auth: { token: driverToken },
    transports: ['websocket']
  });

  await new Promise((resolve) => {
    let connected = 0;
    passSocket.on('connect', () => {
      log('SOCKET', `Passenger WebSocket Connected (id: ${passSocket.id})`);
      // Same handshake as the web app: auth:join with the JWT
      passSocket.emit('auth:join', { userId: passengerUser.id, role: 'passenger', name: passengerUser.name, token: passengerToken });
      connected++;
      if (connected === 2) resolve();
    });

    driverSocket.on('connect', () => {
      log('SOCKET', `Driver WebSocket Connected (id: ${driverSocket.id})`);
      driverSocket.emit('auth:join', { userId: driverUser.id, role: 'driver', name: driverUser.name, token: driverToken });
      connected++;
      if (connected === 2) resolve();
    });
  });

  // Driver goes online at the pickup point, as the driver dashboard does
  const onlineRes = await patchJson('/api/auth/driver-status', {
    isOnline: true,
    coordinates: [77.5946, 12.9716]
  }, driverToken);
  if (onlineRes.ok) {
    log('SOCKET', 'Driver marked online at MG Road, Bangalore.');
  } else {
    log('SOCKET', `Driver online update failed: ${JSON.stringify(onlineRes.data)}`, false);
  }
  // Give the server a moment to process the auth:join events
  await new Promise(r => setTimeout(r, 300));

  // STEP 3: ROUTE PREVIEW & MULTI-TIER ESTIMATION
  console.log('\n--- STEP 3: FARE & ROUTE ESTIMATION (/api/rides/estimate) ---');
  const pickupCoords = [77.5946, 12.9716]; // MG Road, Bangalore
  const dropCoords = [77.6245, 12.9352];   // Koramangala, Bangalore

  const estimateRes = await postJson('/api/rides/estimate', {
    pickupLoc: { type: 'Point', coordinates: pickupCoords },
    dropLoc: { type: 'Point', coordinates: dropCoords }
  });

  if (!estimateRes.ok) {
    log('ESTIMATE', `Route estimation failed: ${JSON.stringify(estimateRes.data)}`, false);
    process.exit(1);
  }

  const { distanceKm, durationMin, estimates } = estimateRes.data;
  log('ESTIMATE', `Route: ${distanceKm} km, ~${durationMin} mins`);
  for (const [key, v] of Object.entries(estimates)) {
    console.log(`   └─ ${v.icon} ${v.name}: ₹${v.fare} | CO2 Saved: ${v.carbonSavedGrams}g`);
  }

  // STEP 4: PASSENGER REQUESTS RIDE
  console.log('\n--- STEP 4: PASSENGER BOOKING REQUEST ---');
  const dispatchedRidePromise = waitForEvent(driverSocket, 'ride:request');

  const bookRes = await postJson('/api/rides', {
    pickupLoc: { type: 'Point', coordinates: pickupCoords },
    pickupAddress: 'MG Road Metro Station, Bangalore',
    dropLoc: { type: 'Point', coordinates: dropCoords },
    dropAddress: 'Koramangala 5th Block, Bangalore',
    vehicleType: 'bike'
  }, passengerToken);

  if (!bookRes.ok) {
    log('BOOKING', `Ride creation failed: ${JSON.stringify(bookRes.data)}`, false);
    process.exit(1);
  }

  const createdRide = bookRes.data;
  log('BOOKING', `Ride Created Successfully (ID: ${createdRide._id || createdRide.id}, Fare: ₹${createdRide.fare})`);
  log('SECURITY', `Generated 4-Digit Security Start PIN: [${createdRide.startOtp}]`);

  // STEP 5: DRIVER RECEIVES DISPATCH ALERT VIA WEBSOCKET
  console.log('\n--- STEP 5: DISPATCH BROADCAST VERIFICATION ---');
  const dispatchedRide = await dispatchedRidePromise;

  if (dispatchedRide) {
    log('DISPATCH', `Driver received incoming ride notification via WebSocket for ride ${dispatchedRide._id || dispatchedRide.id}`);
    if (dispatchedRide.startOtp) {
      log('DISPATCH', 'Ride request sent to the driver includes the start PIN.', false);
    } else {
      log('DISPATCH', 'Ride request sent to the driver does not include the start PIN.');
    }
  } else {
    log('DISPATCH', 'Driver did not receive ride:request within 5 seconds.', false);
  }

  const rideId = createdRide._id || createdRide.id;

  // STEP 6: DRIVER ACCEPTS RIDE
  console.log('\n--- STEP 6: DRIVER ACCEPTS RIDE ---');
  const passengerAcceptedPromise = waitForEvent(passSocket, 'ride:status_changed', d => d.status === 'accepted');

  const acceptRes = await postJson(`/api/rides/${rideId}/accept`, {}, driverToken);
  if (!acceptRes.ok) {
    log('ACCEPT', `Driver accept failed: ${JSON.stringify(acceptRes.data)}`, false);
    process.exit(1);
  }
  log('ACCEPT', `Driver Accepted Ride ${rideId}`);
  const acceptedEvent = await passengerAcceptedPromise;
  if (acceptedEvent) {
    log('ACCEPT', 'Passenger received ride:status_changed (accepted) via WebSocket.');
  } else {
    log('ACCEPT', 'Passenger did not receive the accepted status via WebSocket.', false);
  }
  driverSocket.emit('ride:join', { rideId });
  passSocket.emit('ride:join', { rideId });
  await new Promise(r => setTimeout(r, 300));

  // STEP 7: DRIVER ARRIVES AT PICKUP
  console.log('\n--- STEP 7: DRIVER ARRIVES AT PICKUP ---');
  const passengerArrivedPromise = waitForEvent(passSocket, 'ride:status_changed', d => d.status === 'arrived');

  const arriveRes = await patchJson(`/api/rides/${rideId}/status`, {
    status: 'arrived'
  }, driverToken);

  if (!arriveRes.ok) {
    log('ARRIVE', `Driver arrived update failed: ${JSON.stringify(arriveRes.data)}`, false);
    process.exit(1);
  }
  log('ARRIVE', `Driver arrived at pickup location. Status is now ARRIVED.`);
  if (await passengerArrivedPromise) {
    log('ARRIVE', 'Passenger received ride:status_changed (arrived) via WebSocket.');
  } else {
    log('ARRIVE', 'Passenger did not receive the arrived status via WebSocket.', false);
  }

  // STEP 8: OTP VERIFICATION (FAIL ON WRONG PIN, PASS ON CORRECT PIN)
  console.log('\n--- STEP 8: 4-DIGIT SECURITY START PIN VERIFICATION ---');
  // Attempt with invalid PIN
  const wrongPinRes = await patchJson(`/api/rides/${rideId}/status`, {
    status: 'started',
    otp: '0000'
  }, driverToken);

  if (wrongPinRes.status === 400 || (wrongPinRes.data && wrongPinRes.data.message.includes('Invalid'))) {
    log('SECURITY', `Wrong PIN rejection verified: Driver correctly blocked with invalid PIN (400).`);
  } else {
    log('SECURITY', `Warning: PIN validation response: ${wrongPinRes.status} ${JSON.stringify(wrongPinRes.data)}`, false);
  }

  // Attempt with correct startOtp
  const startRes = await patchJson(`/api/rides/${rideId}/status`, {
    status: 'started',
    otp: createdRide.startOtp
  }, driverToken);

  if (!startRes.ok) {
    log('SECURITY', `Failed to start trip with valid PIN: ${JSON.stringify(startRes.data)}`, false);
    process.exit(1);
  }
  log('SECURITY', `Valid PIN [${createdRide.startOtp}] accepted! Trip status transitioned to STARTED.`);

  // STEP 9: DRIVER COMPLETES RIDE
  console.log('\n--- STEP 9: DRIVER COMPLETES TRIP ---');
  const completeRes = await patchJson(`/api/rides/${rideId}/status`, {
    status: 'completed'
  }, driverToken);

  if (!completeRes.ok) {
    log('COMPLETE', `Trip completion failed: ${JSON.stringify(completeRes.data)}`, false);
    process.exit(1);
  }
  log('COMPLETE', `Trip marked as COMPLETED. Ready for payment settlement.`);

  // STEP 10: PAYMENT CHECKOUT SANDBOX
  console.log('\n--- STEP 10: PAYMENT CHECKOUT SANDBOX ---');
  const paymentOrderRes = await postJson(`/api/payments/${rideId}/create-order`, {}, passengerToken);

  if (paymentOrderRes.ok) {
    const orderId = paymentOrderRes.data.orderId || 'MOCK_ORDER';
    log('PAYMENT', `Payment order generated (Order ID: ${orderId}, Amount: ₹${createdRide.fare}, isMock: ${!!paymentOrderRes.data.isMock})`);

    let verifyPayload;
    if (paymentOrderRes.data.isMock) {
      verifyPayload = {
        isMockPayment: true,
        razorpay_payment_id: 'pay_simulated_' + Date.now(),
        razorpay_order_id: orderId
      };
    } else {
      // Confirm mock bypass is rejected when live Razorpay keys are active
      const blockedMock = await postJson(`/api/payments/${rideId}/verify-payment`, {
        isMockPayment: true,
        razorpay_payment_id: 'pay_blocked_' + Date.now(),
        razorpay_order_id: orderId
      }, passengerToken);
      if (blockedMock.status === 400) {
        log('PAYMENT', 'Confirmed simulated mock payment bypass blocked when Razorpay is configured (400).');
      } else {
        log('PAYMENT', `Expected mock bypass block (400), got ${blockedMock.status}`, false);
      }

      const secret = readRazorpaySecret();
      const paymentId = 'pay_test_' + Date.now();
      const signature = secret
        ? crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex')
        : '';
      verifyPayload = {
        razorpay_payment_id: paymentId,
        razorpay_order_id: orderId,
        razorpay_signature: signature
      };
    }

    const verifyRes = await postJson(`/api/payments/${rideId}/verify-payment`, verifyPayload, passengerToken);

    if (verifyRes.ok) {
      log('PAYMENT', `Payment verification successful. Ride settlement status: PAID.`);
    } else {
      log('PAYMENT', `Payment verification failed: ${JSON.stringify(verifyRes.data)}`, false);
    }
  } else {
    log('PAYMENT', `Payment order failed: ${JSON.stringify(paymentOrderRes.data)}`, false);
  }

  // STEP 11: 5-STAR RATING & REVIEW
  console.log('\n--- STEP 11: PASSENGER RATING & REVIEW ---');
  const ratingRes = await postJson(`/api/rides/${rideId}/rating`, {
    rating: 5,
    review: 'Great ride! Driver was polite and had a safe helmet.'
  }, passengerToken);

  if (ratingRes.ok) {
    log('RATING', `5-Star rating & feedback recorded successfully.`);
  } else {
    log('RATING', `Rating failed: ${JSON.stringify(ratingRes.data)}`, false);
  }

  // STEP 12: RIDE HISTORY AUDIT
  console.log('\n--- STEP 12: RIDE HISTORY AUDIT ---');
  const historyRes = await getJson('/api/rides/history', passengerToken);
  if (historyRes.ok && Array.isArray(historyRes.data)) {
    log('AUDIT', `Ride History retrieved: ${historyRes.data.length} rides found. All states synced.`);
  } else {
    log('AUDIT', `History retrieval failed: ${JSON.stringify(historyRes.data)}`, false);
  }

  passSocket.disconnect();
  driverSocket.disconnect();

  console.log('\n====================================================');
  if (failures === 0) {
    console.log('🎉 ALL END-TO-END CHECKS PASSED');
  } else {
    console.log(`❌ ${failures} CHECK(S) FAILED`);
  }
  console.log('====================================================');
  process.exit(failures === 0 ? 0 : 1);
}

runEndToEndTest().catch(err => {
  console.error('Test execution error:', err);
  process.exit(1);
});
