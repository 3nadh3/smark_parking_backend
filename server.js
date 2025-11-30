const express = require('express');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const cors = require('cors');

// Load environment variables
dotenv.config(); 

const app = express();
const PORT = process.env.PORT || 3001; 

// Middleware
app.use(cors());
app.use(express.json()); 

// --- DATABASE CONNECTION POOL (Fixed for TiDB) ---
const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT || 4000, 
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    // ⬇️ THIS IS THE FIX FOR "INSECURE TRANSPORT" ⬇️
    ssl: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true
    }
});

// ==================================================================
// ENDPOINT 1: Query Console (Flexible, LIMIT 50)
// ==================================================================
app.post('/api/query', async (req, res) => {
    const { query } = req.body;
    
    // 1. FIX: Trim whitespace AND remove any trailing semicolon
    let finalQuery = query.trim().replace(/;$/, ''); 

    // Security Check: Only allow SELECT
    if (!finalQuery.toUpperCase().startsWith('SELECT')) {
        return res.status(403).json({ 
            status: 'error', 
            message: 'Command blocked. Only SELECT queries are permitted.' 
        });
    }

    // Default Limit if missing
    if (!finalQuery.toUpperCase().includes('LIMIT')) {
        finalQuery += ' LIMIT 50'; 
    }
    
    try {
        const [rows, fields] = await pool.query(finalQuery);
        const columnHeaders = fields ? fields.map(f => f.name) : [];

        res.json({ 
            status: 'success', 
            data: rows,
            headers: columnHeaders
        });
    } catch (error) {
        console.error('SQL Execution Error:', error.message);
        res.status(500).json({ status: 'error', message: 'SQL Error: ' + error.message });
    }
});

// ==================================================================
// ENDPOINT 2: Database Viewer (Strict LIMIT 5)
// ==================================================================
app.get('/api/database/data/:tableName', async (req, res) => {
    const tableName = req.params.tableName;

    const validTables = ['Customer', 'Vehicle', 'ParkingLot', 'ParkingSpot', 'Staff', 'Booking'];
    if (!validTables.includes(tableName)) {
        return res.status(400).json({ status: 'error', message: 'Invalid table name.' });
    }

    try {
        const query = `SELECT * FROM ${tableName} LIMIT 5`; 
        const [rows] = await pool.query(query);

        res.json({ status: 'success', data: rows });
    } catch (error) {
        console.error('Viewer Data Error:', error);
        res.status(500).json({ status: 'error', message: 'Failed to fetch table data.' });
    }
});

// ==================================================================
// ENDPOINT 3: Manual Trigger (Checkout Logic)
// Use this API via Postman to simulate the Trigger behavior
// ==================================================================
app.put('/api/bookings/:id/checkout', async (req, res) => {
    const bookingId = req.params.id;

    // Start a Transaction
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // 1. Get Booking Details
        const [bookingRows] = await connection.query(
            `SELECT b.ParkingSpotID, b.TimeIn, pl.HourlyRate 
             FROM Booking b 
             JOIN ParkingSpot ps ON b.ParkingSpotID = ps.ParkingSpotID
             JOIN ParkingLot pl ON ps.ParkingLotID = pl.ParkingLotID
             WHERE b.BookingID = ?`, 
            [bookingId]
        );

        if (bookingRows.length === 0) {
            await connection.rollback();
            return res.status(404).json({ status: 'error', message: 'Booking not found.' });
        }

        const booking = bookingRows[0];
        const spotId = booking.ParkingSpotID;
        
        // Calculate Cost
        const durationHours = (new Date() - new Date(booking.TimeIn)) / 36e5;
        const cost = (Math.max(durationHours, 1) * booking.HourlyRate).toFixed(2);

        // 2. Mark Booking as Completed
        await connection.query(
            `UPDATE Booking SET Status = 'Completed', TimeOut = NOW(), Cost = ? WHERE BookingID = ?`, 
            [cost, bookingId]
        );

        // 3. THE TRIGGER LOGIC: Manually Mark Spot as Available
        await connection.query(
            `UPDATE ParkingSpot SET Status = 'Available' WHERE ParkingSpotID = ?`,
            [spotId]
        );

        await connection.commit();
        res.json({ status: 'success', message: 'Checkout complete. Spot is now Available.', cost: cost });

    } catch (error) {
        await connection.rollback();
        console.error(error);
        res.status(500).json({ status: 'error', message: 'Checkout failed.' });
    } finally {
        connection.release();
    }
});

// --- SERVER START ---
app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log('API Ready: SSL Enabled for TiDB Cloud.');
});