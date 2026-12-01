import { createToken, verifyToken } from "./jwt_auth_example.ts";



async function handler (req: Request) {

    const path = new URL(req.url).pathname;

    if(path === "/auth" && req.method === "POST") {
    
        // Simuloidaan käyttäjän kirjautuminen ja luodaan JWT-tunnus

        const payload = { userId: 123, role: "admin" };
        const token = await createToken(payload);

        return new Response(JSON.stringify({ token }), {
            headers: { "Content-Type": "application/json" },
        });
    
    }

    if(path === "/protected" && req.method === "GET") {

        const authHeader = req.headers.get("Authorization");

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return new Response(JSON.stringify({ error: "Unauthorized" }), {
                status: 401,
                headers: { "Content-Type": "application/json" },
            });
        }

        const token = authHeader.split(" ")[1];

        try {
            
            const payload = await verifyToken(token);
            
            return new Response(JSON.stringify({ message: "Access granted", payload }), {
                headers: { "Content-Type": "application/json" },
            });

        } catch (error) {
            
            return new Response(JSON.stringify({ error: "Unauthorized" }), {
                status: 401,
                headers: { "Content-Type": "application/json" },
            });
            
        }

    }

    return new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
    });

}


if(import.meta.main) {

    Deno.serve({ port: 8000 }, handler);

}
