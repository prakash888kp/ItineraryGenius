
'use server';

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { generateImage } from './generate-image';
import {
  GeneratePersonalizedItineraryOutput,
  GeneratePersonalizedItineraryOutputSchema,
  GeneratePersonalizedItineraryInputSchema,
  GeneratePersonalizedItineraryInput,
} from './itinerary-schemas';

function createTextPrompt(input: GeneratePersonalizedItineraryInput, firstDay: number, lastDay: number): string {
  // Explicitly define the full schema in the prompt for clarity.
  const schemaForPrompt = `{
    "tripTitle": "string",
    "overview": "string",
    "itinerary": [
      {
        "day": "number",
        "title": "string", 
        "imagePrompt": "string",
        "morning": {
          "title": "string",
          "activities": [
            {
              "time": "string",
              "activity": "string",
              "description": "string",
              "location": {
                "lat": "number",
                "lon": "number",
                "address": "string",
                "phone": "string",
                "website": "string"
              },
              "estimatedCost": "number"
            }
          ]
        },
        "afternoon": {
          "title": "string",
          "activities": [
            {
              "time": "string",
              "activity": "string",
              "description": "string",
              "location": {
                "lat": "number",
                "lon": "number",
                "address": "string",
                "phone": "string",
                "website": "string"
              },
              "estimatedCost": "number"
            }
          ]
        },
        "evening": {
          "title": "string",
          "activities": [
            {
              "time": "string",
              "activity": "string",
              "description": "string",
              "location": {
                "lat": "number",
                "lon": "number",
                "address": "string",
                "phone": "string",
                "website": "string"
              },
              "estimatedCost": "number"
            }
          ]
        },
        "notes": "string"
      }
    ],
    "budget": {
      "accommodation": "number",
      "food": "number",
      "activities": "number",
      "total": "number",
      "accommodationOptions": [
        {
          "type": "string",
          "costPerNight": "number"
        }
      ],
      "activityCosts": [
        {
          "activityName": "string",
          "estimatedCost": "number"
        }
      ]
    },
    "practicalInfo": {
      "packingList": ["string"],
      "localEtiquette": ["string"],
      "localPhrases": [
        {
          "phrase": "string",
          "translation": "string"
        }
      ],
      "currency": "string",
      "transportationTips": ["string"],
      "visaInfo": "string",
      "emergencyContacts": {
        "string": "string"
      },
      "mapUrl": "string"
    }
  }`;

  return `
    You are an expert travel planner. Your task is to generate a personalized travel itinerary in JSON format.
    The output MUST be valid JSON and strictly adhere to the following schema. Ensure ALL fields are included and have the correct data types. For optional fields, include them if you have relevant information, otherwise omit them.
    ${schemaForPrompt}

    Based on the following preferences, generate the complete itinerary:
    - Destination: ${input.destination}
    - Duration: ${input.duration} days
    - Requested days: ${firstDay} through ${lastDay}, inclusive
    - Interests: ${input.interests}
    - Budget: ${input.budget}
    ${input.travelers ? `- Number of travelers: ${input.travelers}` : ''}
    ${input.travelStyle ? `- Travel Style: This traveler is a '${input.travelStyle}'. Tailor the suggestions for activities, accommodation, and tone to fit this style.` : ''}

    Return exactly ${lastDay - firstDay + 1} days, numbered ${firstDay} through ${lastDay} in ascending order. Only day 1 should include arrival, and only day ${input.duration} should include departure. The trip summary and daily budget should describe the whole trip. Include one main activity per morning, afternoon, and evening. Keep each description to one sentence. Include estimated times and costs and provide addresses, phone numbers, and websites when known. Prioritize including every requested day over optional details.
  `;
}

const DAYS_PER_REQUEST = 3;

const CompactActivitySchema = z.tuple([z.string(), z.string(), z.number(), z.number()]);
const CompactItinerarySchema = z.object({
  title: z.string(),
  overview: z.string(),
  currency: z.string(),
  dailyCosts: z.tuple([z.number(), z.number(), z.number()]),
  days: z.array(z.tuple([z.number(), z.string(), CompactActivitySchema, CompactActivitySchema, CompactActivitySchema])),
});

function compactPrompt(input: GeneratePersonalizedItineraryInput, firstDay: number, lastDay: number) {
  return `Generate a ${input.duration}-day travel plan for ${JSON.stringify(input.destination)}
with these interests: ${JSON.stringify(input.interests)}. Budget: ${input.budget}.
Travel style: ${JSON.stringify(input.travelStyle ?? '')}. Travelers: ${input.travelers ?? 1}.
Requested days: ${firstDay} through ${lastDay}, inclusive.
Use this exact JSON structure with each row's activities in morning, afternoon, evening order:
{"title":"Kyoto trip","overview":"Short summary","currency":"JPY","dailyCosts":[50,25,20],"days":[[1,"Old Kyoto",["Temple visit","See the historic grounds",35.01,135.78],["Market","Try seasonal street food",35.00,135.76],["Riverside walk","Stroll along the river",35.00,135.77]]]}
dailyCosts is accommodation, food, activities in USD. Each activity is [name,description,latitude,longitude].
Include exactly ${lastDay - firstDay + 1} numbered rows. Keep descriptions to six words and output compact JSON without indentation. Use real venues and numeric coordinates.`;
}

function expandCompactItinerary(data: unknown): GeneratePersonalizedItineraryOutput {
  const { title, overview, currency, dailyCosts, days } = CompactItinerarySchema.parse(data);
  const [accommodation, food, activities] = dailyCosts;
  const part = ([activity, description, lat, lon]: z.infer<typeof CompactActivitySchema>) => ({
    title: activity,
    activities: [{ activity, description, location: { lat, lon } }],
  });
  return {
    tripTitle: title,
    overview,
    itinerary: days.map(([day, title, morning, afternoon, evening]) => ({
      day, title, imagePrompt: title, morning: part(morning), afternoon: part(afternoon), evening: part(evening),
    })),
    budget: { accommodation, food, activities, total: accommodation + food + activities },
    practicalInfo: { currency, packingList: [], localEtiquette: [], localPhrases: [], transportationTips: [],
      visaInfo: 'Check official entry requirements for your nationality.', emergencyContacts: {} },
  };
}

async function generateDays(input: GeneratePersonalizedItineraryInput, firstDay: number, lastDay: number, apiKey?: string) {
  const compact = !apiKey && input.duration > DAYS_PER_REQUEST;
  const body = JSON.stringify({
    model: 'openai-fast',
    messages: [{ role: 'user', content: compact ? compactPrompt(input, firstDay, lastDay) : createTextPrompt(input, firstDay, lastDay) }],
    response_format: { type: 'json_object' },
  });
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const url = apiKey ? 'https://gen.pollinations.ai/v1/chat/completions' : 'https://text.pollinations.ai/openai';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(60_000),
      });
      if ([401, 402, 403, 429].includes(response.status)) {
        throw new Error('The itinerary provider is unavailable or rate-limited.', { cause: response.status });
      }
      if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
      const completion = await response.json();
      const content = completion?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') throw new Error('Provider returned no itinerary text');
      const data = JSON.parse(content);
      const result = compact ? expandCompactItinerary(data) : GeneratePersonalizedItineraryOutputSchema.parse(data);
      if (result.itinerary.length !== lastDay - firstDay + 1 ||
          !result.itinerary.every((day, index) => day.day === firstDay + index)) {
        throw new Error('Provider returned missing or out-of-order days');
      }
      return result;
    } catch (error) {
      if (error instanceof Error && typeof error.cause === 'number') throw error;
      if (attempt === 1) {
        console.error(`Failed to generate days ${firstDay}-${lastDay}`, error);
        break;
      }
    }
  }
  throw new Error(`Could not generate days ${firstDay}-${lastDay}. Try again.`);
}

const generateItineraryFlow = ai.defineFlow(
  {
    name: 'generateItineraryFlow',
    inputSchema: GeneratePersonalizedItineraryInputSchema,
    outputSchema: GeneratePersonalizedItineraryOutputSchema.extend({ input: GeneratePersonalizedItineraryInputSchema }),
  },
  async (input) => {
    const apiKey = process.env.POLLINATIONS_API_KEY?.trim();
    const daysPerRequest = apiKey ? DAYS_PER_REQUEST : input.duration;
    const batches = [];
    for (let firstDay = 1; firstDay <= input.duration; firstDay += daysPerRequest) {
      batches.push(generateDays(input, firstDay, Math.min(firstDay + daysPerRequest - 1, input.duration), apiKey));
    }
    const sections = await Promise.all(batches);
    const itineraryResult = sections[0];
    const days = sections.flatMap(section => section.itinerary);

    // STEP 2: Generate images per day using your generateImage helper
    const itineraryWithImages = await Promise.all(
      days.map(async (day) => {
        try {
          // Use a simpler prompt for image generation
          const imagePrompt = `A scenic view of ${input.destination} related to: ${day.title}`;
          const { imageUrl } = await generateImage({ prompt: imagePrompt });
          return { ...day, imageUrl };
        } catch (err) {
          console.error(`Image failed for day ${day.day}`, err);
          return { ...day, imageUrl: `https://placehold.co/600x400.png` }; // Provide a placeholder on failure
        }
      })
    );
    
    // STEP 3: Combine the AI-generated itinerary with the original input
    return { ...itineraryResult, itinerary: itineraryWithImages, input: input };
  }
);


export async function generatePersonalizedItinerary(input: GeneratePersonalizedItineraryInput): Promise<GeneratePersonalizedItineraryOutput & { input: GeneratePersonalizedItineraryInput }> {
  try {
    return await generateItineraryFlow(input);
  } catch (e: any) {
    console.error("Itinerary generation flow failed:", e);
    throw new Error(`Failed to communicate with AI. ${e.message}`);
  }
}
