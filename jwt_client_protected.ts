

async function testProtected() {

    const response = await fetch("http://localhost:8000/protected", {
        method: "GET",
        headers: {
            "Authorization": "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOjEyMywicm9sZSI6ImFkbWluIiwiaWF0IjoxNzk2MTMzMzk4LCJleHAiOjE3OTYxNDA1OTh9.cCqSXI0MTxbIQv2BQK-7CKoJ0pgjGSUXw1DOUZJBYfQ"
        }
    });

    if (!response.ok) {
        throw new Error("Access denied");
    }

    const data = await response.json(); 

    console.log("Received Token:", data);

}


await testProtected()