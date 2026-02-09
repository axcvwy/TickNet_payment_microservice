require('dotenv').config();
const express = require('express');
const cors = require('cors');

// prend la clé secrète de Stripe depuis les variables d'environnement
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const app = express();

// Middleware
app.use(cors()); // laisse les requêtes de n'importe quelle origine (à ajuster en production)

// Preserve raw body for Stripe webhook signature verification while still parsing JSON
app.use(express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  }
})); // laisse le serveur comprendre les requêtes JSON

// LES ROUTES / APIs

// 1. Health Check (To test if server is running)
app.get('/', (req, res) => {
    res.send({ status: 'Service de paiement en cours d exécution' });
});

// cette route est appelée par le frontend pour créer une session de paiement Stripe Checkout
app.post('/create-checkout-session', async (req, res) => {
  try {
    const { titreSpectacle, seanceId, quantity, unitAmount, currency, visiteurId } = req.body;

    // Minimal validation
    if (!quantity || quantity < 1) {
      return res.status(400).send({ error: "La quantité doit être >= 1" });
    }
    if (!unitAmount || unitAmount < 1) {
      return res.status(400).send({ error: "unitAmount (en centimes) est requis" });
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency: currency || 'eur',
            product_data: {
              name: titreSpectacle ? `Billet - ${titreSpectacle}` : `Billet - Séance ${seanceId}`,
            },
            unit_amount: unitAmount, // en centimes: 1200 => 12.00€
          },
          quantity: quantity,
        },
      ],
      success_url: "http://localhost:5173/paiement/succes?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: "http://localhost:5173/panier?canceled=1",
      metadata: Object.assign({
        seanceId: String(seanceId ?? ''),
        quantity: String(quantity),
      }, visiteurId ? { visiteurId: String(visiteurId) } : {}),
    });

    // envoie l'URL de la session de paiement au frontend pour rediriger l'utilisateur
    return res.send({ url: session.url, sessionId: session.id });
  } catch (error) {
    console.error("Stripe Error:", error);
    return res.status(500).send({ error: error.message });
  }
});


// cette route est appelée par Stripe via webhook pour nous informer des événements liés aux paiements (ex: paiement réussi)
const axios = require('axios')

app.post('/webhook', async (req, res) => {
  const sig = req.headers['stripe-signature'];
  console.log('Webhook received. stripe-signature present:', !!sig)

  let event;
  try {
    const raw = req.rawBody || req.body || '';
    event = stripe.webhooks.constructEvent(
      raw,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Traite l'événement de paiement réussi
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    console.log('Paiement Checkout confirmé:', session.id);
    console.log('Session metadata:', session.metadata)

    // Ici, on peut appeler notre backend Spring Boot pour créer la réservation correspondante
    try {
      const meta = session.metadata || {};
      const seanceId = meta.seanceId || meta.sessionId || '';
      const quantity = parseInt(meta.quantity || '1', 10) || 1;
      const visiteurId = meta.visiteurId || null;

      if (visiteurId && seanceId) {
        // Appelle le backend pour créer la réservation
        const backendUrl = process.env.BACKEND_URL || 'http://localhost:8080';
        try {
          const resp = await axios.post(`${backendUrl}/api/reservations`, {
            visiteurId: Number(visiteurId),
            sessionId: Number(seanceId),
            nbPlaces: Number(quantity)
          }, { headers: { 'Content-Type': 'application/json' } })

          if (resp.status === 201 || resp.status === 200) {
            console.log('Reservation created on backend for session', seanceId, 'visiteur', visiteurId);
          } else {
            console.error('Failed to create reservation on backend:', resp.status, resp.data);
          }
        } catch (err) {
          console.error('Error calling backend to create reservation:', err?.response?.status, err?.response?.data || err.message || err);
        }
      } else {
        console.warn('Webhook: missing visiteurId or seanceId in metadata — cannot auto-create reservation');
      }
    } catch (e) {
      console.error('Error while creating reservation on backend:', e);
    }
  }

  res.json({ received: true });
});



// START SERVER
const PORT = process.env.PORT || 4242;
app.listen(PORT, () => {
    console.log(`Service de paiement en cours d'exécution sur http://localhost:${PORT}`);
});
