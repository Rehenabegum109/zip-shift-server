const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const express = require('express');
const cors = require('cors');
require('dotenv').config();
const stripe = require('stripe')(process.env.STRIPE_SICRET);

const app = express();
const port = process.env.PORT || 3000;

const crypto = require("crypto");

function generateTrackingId(region = "GEN") {
  const prefix = "ZIP"; // your company code
  const date = new Date().toISOString().split('T')[0].replace(/-/g, "");
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();

  return `${prefix}-${region.toUpperCase()}-${date}-${random}`;
}

// Example:
console.log(generateTrackingId("CHTG"));

app.use(cors());
app.use(express.json());

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@cluster0134.xqhi49c.mongodb.net/?appName=Cluster0134`;
const client = new MongoClient(uri, {
  serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true },
});

async function run() {
  try {
    await client.connect();
    console.log("MongoDB Connected Successfully!");
    const db = client.db('zip_shift_db');
    const parcelsCollection = db.collection('parcels');
    const paymentCollection=db.collection('payments')
    // POST create parcel
    app.post('/percels', async (req, res) => {
      try {
        const parcel = { ...req.body, createdAt: new Date() };
        const result = await parcelsCollection.insertOne(parcel);
        res.json(result);
      } catch (err) {
        res.status(500).json({ message: 'Internal server error' });
      }
    });

    // GET parcels for user
    app.get('/percels', async (req, res) => {
      try {
        const email = req.query.email;
        const filter = email ? { senderEmail: email } : {};
        const result = await parcelsCollection.find(filter).sort({ createdAt: -1 }).toArray();
        res.json(result);
      } catch (err) {
        res.status(500).json({ message: 'Internal server error' });
      }
    });
    // GET parcel by id 
    app.get('/percels/:id', async (req, res) => {
      try {
        const id = req.params.id;
        const parcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });
        if (!parcel) return res.status(404).json({ message: 'Parcel not found' });
        res.json(parcel);
      } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Internal server error' });
      }
    });

    // POST create Stripe checkout session
        // CREATE STRIPE CHECKOUT SESSION
    // ---------------------
app.post('/create-checkout-session', async (req, res) => {
  try {
    const { parcelId, parcelName, senderEmail, cost, senderRegion } = req.body;
    const amount = parseInt(cost) * 100; // cents

    const session = await stripe.checkout.sessions.create({
      line_items: [
        {
          price_data: {
            currency: 'USD',
            unit_amount: amount,
            product_data: { name: parcelName }
          },
          quantity: 1
        }
      ],
      customer_email: senderEmail,
      mode: 'payment',
      metadata: {  // ✅ Save parcelName here!
        parcelId,
        parcelName,
        customerEmail: senderEmail,
        senderRegion
      },
      payment_intent_data: {
        metadata: {
          parcelId,
          parcelName,
          customerEmail: senderEmail,
          senderRegion
        }
      },
      success_url: `${process.env.YOUR_DOMAIN}/deshboard/payment-success?session_id={CHECKOUT_SESSION_ID}&parcelId=${parcelId}`,
      cancel_url: `${process.env.YOUR_DOMAIN}/deshboard/payment-cancel?parcelId=${parcelId}`,
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});


    // PATCH update payment status
   app.patch('/percels/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body; // { paymentStatus: "paid" }
    const result = await parcelsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );
    if (result.matchedCount === 0)
      return res.status(404).json({ message: 'Parcel not found' });
    res.json({ message: "Updated successfully", result });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Internal server error' });
  }
});

// DELETE parce
app.delete('/percels/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await parcelsCollection.deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return res.status(404).json({ message: 'Parcel not found' });
    }
    res.json({ message: 'Parcel deleted successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Internal server error' });
  }
});
    // ---------------------
    app.patch('/payment-success', async (req, res) => {
      try {
        const { session_id, parcelId } = req.query;
        if (!session_id || !parcelId) return res.status(400).json({ error: 'Missing session_id or parcelId' });

        const session = await stripe.checkout.sessions.retrieve(session_id);
        if (session.payment_status !== 'paid') return res.json({ success: false, message: 'Payment not completed' });

        const paymentIntent = await stripe.paymentIntents.retrieve(session.payment_intent);

        // Get parcel to determine region for tracking ID
        const parcel = await parcelsCollection.findOne({ _id: new ObjectId(parcelId) });
        const trackingId = generateTrackingId(parcel?.senderRegion || "GEN");

        // Update parcel with tracking ID and payment status
        const modifyParcel = await parcelsCollection.updateOne(
          { _id: new ObjectId(parcelId) },
          { $set: { paymentStatus: 'paid', trackingId } }
        );

        // Save payment record
        const payment = {
          amount: paymentIntent.amount_received / 100,
          currency: paymentIntent.currency,
          customerEmail: session.customer_email,
          parcelId: session.metadata.parcelId,
          parcelName: session.metadata.parcelName,
          transactionId: session.payment_intent,
          paymentStatus: session.payment_status,
          paidAt: new Date(),
          trackingId
        };

        const paymentInfo = await paymentCollection.insertOne(payment);

        return res.json({
          success: true,
          modifyParcel,
          paymentInfo,
          trackingId,
          transactionId: session.payment_intent
        });

      } catch (err) {
        console.error(err);
        return res.status(500).json({ error: err.message });
      }
    });

    // GET all payment history
app.get('/payment-history', async (req, res) => {
  try {
    const email = req.query.email; // optional, specific user
    const filter = email ? { customerEmail: email } : {};
    const payments = await paymentCollection.find(filter).sort({ paidAt: -1 }).toArray();
    res.json(payments);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});






  } catch (error) {
    console.error("MongoDB connection error:", error);
  }
}

run();

app.get('/', (req, res) => res.send('Hello World'));

app.listen(port, () => console.log(`Server running on port ${port}`));
