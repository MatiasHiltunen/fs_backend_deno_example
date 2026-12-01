

async function login() {

    const response = await fetch("http://localhost:8000/auth", {
        method: "POST",
    });

    if (!response.ok) {
        throw new Error("Login failed");
    }

    const data = await response.json(); 

    console.log("Received Token:", data);

}


await login()